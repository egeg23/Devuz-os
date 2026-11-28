// SPDX-License-Identifier: LGPL-2.1-or-later
// «Ядро» и речь без коробки: режим «две модели» (выбор по языку фразы) и свои
// слова клиента. Настоящий server.js с путями во временной папке
// (DEVUZ_CORE_ROOT) и двумя поддельными серверами речи вместо GigaAM и
// whisper. Запуск: node --test tests/core-stt.test.js (секунды).
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { spawn } = require("node:child_process");

const SERVER = path.join(__dirname, "../mkosi.extra/usr/lib/devuz/core/server.js");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "core-stt-"));
const TOKEN = crypto.randomBytes(16).toString("hex");

// Что «слышит» основная модель (GigaAM пишет русское кириллицей, узбекское — латиницей).
const MAIN = {
  RU: "Завтра в десять часов совещание по новому проекту",
  UZ: "Ertaga soat o'nda yig'ilish bo'ladi, hammasi yaxshi",
  MIX: "Короче bu narsa yaxshi, lekin очень дорого получается",
};
function fakeStt(name, answer) {
  const calls = [];
  const srv = http.createServer((req, res) => {
    const parts = [];
    req.on("data", (c) => parts.push(c));
    req.on("end", () => {
      const body = Buffer.concat(parts).toString("utf8");
      const field = (k) => { const m = new RegExp(`name="${k}"\\r\\n\\r\\n([^\\r]*)\\r\\n`).exec(body); return m ? m[1] : undefined; };
      const audio = /filename="audio"[^]*?\r\n\r\n([^]*?)\r\n--/.exec(body)[1];
      const call = { audio, language: field("language"), prompt: field("prompt"), carry: field("carry_initial_prompt") };
      calls.push(call);
      const text = answer(call);
      const out = JSON.stringify({ task: "transcribe", language: call.language === "auto" ? null : call.language, duration: 2.5, text, segments: [{ start: 0, end: 2.5, text }] });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(out);
    });
  });
  return new Promise((ok) => srv.listen(0, "127.0.0.1", () => ok({ srv, calls, url: `http://127.0.0.1:${srv.address().port}`, name })));
}

let main, uz, core, port;
function tasks(withUz) {
  const t = {
    backends: {
      stt: { url: main.url, concurrency: 1, timeout_s: 10 },
      "stt-uz": { url: uz.url, concurrency: 1, timeout_s: 10 },
    },
    tasks: { stt: { backend: "stt", model: "stt", ...(withUz ? { uz: { backend: "stt-uz", model: "stt-uz" } } : {}) } },
  };
  fs.writeFileSync(path.join(root, "etc/devuz/core/tasks.json"), JSON.stringify(t));
}
async function reload(withUz) {
  tasks(withUz);
  core.kill("SIGHUP");
  await new Promise((r) => setTimeout(r, 300));
}
async function ask(audio, lang) {
  const r = await fetch(`http://127.0.0.1:${port}/v1/audio/transcriptions?model=stt&language=${lang}`, {
    method: "POST", headers: { authorization: `Bearer ${TOKEN}` }, body: audio,
  });
  return { status: r.status, j: await r.json() };
}
const reset = () => { main.calls.length = 0; uz.calls.length = 0; };

test.before(async () => {
  main = await fakeStt("main", (c) => MAIN[c.audio] || "");
  uz = await fakeStt("uz", (c) => `uzbek javob: ${c.audio}`);
  for (const d of ["etc/devuz/core/apps.d", "usr/share/devuz/core", "run/devuz/box", "run/devuz/core", "var/lib/devuz/core", "var/lib/devuz/stt-words"])
    fs.mkdirSync(path.join(root, d), { recursive: true });
  fs.writeFileSync(path.join(root, "etc/devuz/core/apps.d/office.json"),
    JSON.stringify({ token_sha256: crypto.createHash("sha256").update(TOKEN).digest("hex"), tasks: ["stt"], priority: "live" }));
  tasks(true);
  port = 20000 + Math.floor(Math.random() * 20000);
  core = spawn(process.execPath, [SERVER], { env: { ...process.env, DEVUZ_CORE_ROOT: root, DEVUZ_CORE_PORT: String(port) }, stdio: ["ignore", "pipe", "pipe"] });
  let log = "";
  await new Promise((ok, bad) => {
    const t = setTimeout(() => bad(new Error("«Ядро» не поднялось: " + log)), 5000);
    core.stdout.on("data", (c) => { log += c; if (log.includes(`127.0.0.1:${port}`)) { clearTimeout(t); ok(); } });
  });
});
test.after(() => { core.kill(); main.srv.close(); uz.srv.close(); fs.rmSync(root, { recursive: true, force: true }); });

test("auto, русская фраза — отвечает основная, узбекская не зовётся", async () => {
  reset();
  const { status, j } = await ask("RU", "auto");
  assert.equal(status, 200);
  assert.equal(j.text, MAIN.RU);
  assert.equal(j.model, "stt");
  assert.equal(j.detected, "ru");
  assert.equal(uz.calls.length, 0);
});

test("auto, узбекская и смешанная — повтор на узбекской модели с языком uz", async () => {
  for (const [audio, det] of [["UZ", "uz"], ["MIX", "mixed"]]) {
    reset();
    const { j } = await ask(audio, "auto");
    assert.equal(j.model, "stt-uz", audio);
    assert.equal(j.detected, det, audio);
    assert.equal(j.text, `uzbek javob: ${audio}`);
    assert.equal(main.calls[0].language, "auto");
    assert.equal(uz.calls[0].language, "uz");
  }
});

test("language=uz — сразу узбекская; ru — только основная, язык не определяется", async () => {
  reset();
  let { j } = await ask("UZ", "uz");
  assert.equal(j.model, "stt-uz");
  assert.equal(main.calls.length, 0);
  assert.equal(j.detected, undefined);
  reset();
  ({ j } = await ask("UZ", "ru"));
  assert.equal(j.model, "stt");
  assert.equal(uz.calls.length, 0);
});

test("свои слова: подсказка whisper в каждом окне и исправление текста", async () => {
  fs.writeFileSync(path.join(root, "var/lib/devuz/stt-words/words.txt"), "# слова клиента\nПроектус\nDevUz\n");
  reset();
  const { j } = await ask("RU", "auto");
  assert.equal(main.calls[0].prompt, "Проектус, DevUz");
  assert.equal(main.calls[0].carry, "true");
  assert.equal(j.text, "Завтра в десять часов совещание по новому Проектус");
  assert.equal(j.segments[0].text, j.text);
  fs.rmSync(path.join(root, "var/lib/devuz/stt-words/words.txt"));
  reset();
  await ask("RU", "auto");
  assert.equal(main.calls[0].prompt, undefined);
});

test("учёт: по строке на каждый вызов модели, без текста", async () => {
  reset();
  await ask("UZ", "auto");
  const day = new Date().toISOString().slice(0, 10);
  await new Promise((r) => setTimeout(r, 100));
  const rows = fs.readFileSync(path.join(root, `var/lib/devuz/core/usage-${day}.jsonl`), "utf8").trim().split("\n").map(JSON.parse);
  const last = rows.slice(-2).map((x) => x.model);
  assert.deepEqual(last, ["stt", "stt-uz"]);
  assert.ok(rows.every((x) => !("text" in x)));
});

test("узбекская модель недоступна — отвечает основная, без ошибки", async () => {
  await new Promise((r) => uz.srv.close(r));
  reset();
  let { status, j } = await ask("UZ", "auto");
  assert.equal(status, 200);
  assert.equal(j.model, "stt");
  assert.equal(j.text, MAIN.UZ);
  ({ status, j } = await ask("UZ", "uz"));
  assert.equal(status, 200);
  assert.equal(j.model, "stt");
  assert.equal(main.calls.at(-1).language, "uz");
});

test("одна модель (таблица без uz, как на Лайт) — как раньше, только поле model", async () => {
  await reload(false);
  reset();
  const { j } = await ask("UZ", "auto");
  assert.equal(j.model, "stt");
  assert.equal(j.detected, undefined);
  assert.equal(j.language, null);
  assert.equal(j.text, MAIN.UZ);
});

test("таблица с uz на тот же бэкенд — отказ, прежняя таблица остаётся", async () => {
  const t = JSON.parse(fs.readFileSync(path.join(root, "etc/devuz/core/tasks.json"), "utf8"));
  t.tasks.stt.uz = { backend: "stt", model: "x" };
  fs.writeFileSync(path.join(root, "etc/devuz/core/tasks.json"), JSON.stringify(t));
  core.kill("SIGHUP");
  await new Promise((r) => setTimeout(r, 300));
  const { status } = await ask("RU", "auto");
  assert.equal(status, 200);
});
