// SPDX-License-Identifier: LGPL-2.1-or-later
// «Ядро» и живой поток речи (договор v6) без коробки: настоящий server.js с
// путями во временной папке и поддельными службами речи — потоковой (как
// GigaAM: /health с полем vad, /stream → NDJSON), обычной (как whisper:
// только /inference — «Ядро» режет поток на фразы само) и узбекской.
// Плюс мелкие части core/stt-stream.js. Запуск: node --test tests/core-stream.test.js
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { spawn } = require("node:child_process");
const S = require("../mkosi.extra/usr/lib/devuz/core/stt-stream.js");

const SERVER = path.join(__dirname, "../mkosi.extra/usr/lib/devuz/core/server.js");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "core-stream-"));
const TOKEN = crypto.randomBytes(16).toString("hex");
const NIGHT = crypto.randomBytes(16).toString("hex");

// «Речь» для громкости: шум с огибающей; тишина — нули. PCM s16le.
function pcm(rate, parts) {
  const out = [];
  let seed = 1;
  const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff - 0.5; };
  for (const [kind, sec] of parts) {
    const n = Math.round(sec * rate), b = Buffer.alloc(n * 2);
    if (kind === "s") for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(rnd() * 0.5 * (0.6 + 0.4 * Math.sin(2 * Math.PI * 4 * i / rate)) * 32767), i * 2);
    out.push(b);
  }
  return Buffer.concat(out);
}

function server(handler) {
  const srv = http.createServer(handler);
  return new Promise((ok) => srv.listen(0, "127.0.0.1", () => ok({ srv, url: `http://127.0.0.1:${srv.address().port}` })));
}
const body = (req) => new Promise((ok) => { const p = []; req.on("data", (c) => p.push(c)); req.on("end", () => ok(Buffer.concat(p))); });

// Потоковая служба: после каждых 1,0 с звука — partial, в конце — final.
let streamSeen = [];
const TEXTS = { ru: "Завтра в десять часов совещание по новому проекту", uz: "Ertaga soat o'nda yig'ilish bo'ladi, hammasi yaxshi" };
async function fakeStream() {
  return server(async (req, res) => {
    if (req.method === "GET" && req.url === "/health") { res.writeHead(200); return res.end(JSON.stringify({ status: "ok", vad: "silero", streams: 0 })); }
    if (req.method !== "POST" || !req.url.startsWith("/stream")) { res.writeHead(404); return res.end("{}"); }
    const u = new URL(req.url, "http://x");
    const rate = Number(u.searchParams.get("rate"));
    const seen = { prio: req.headers["x-devuz-priority"], lang: u.searchParams.get("language"), rate, bytes: 0, chunked: req.headers["transfer-encoding"] };
    streamSeen.push(seen);
    res.writeHead(200, { "content-type": "application/x-ndjson" });
    res.write(JSON.stringify({ type: "ready", partials: true }) + "\n");
    let next = rate * 2;
    req.on("data", (c) => {
      seen.bytes += c.length;
      while (seen.bytes >= next) { res.write(JSON.stringify({ type: "partial", id: 0, start: 0.5, text: "завтра проекту" }) + "\n"); next += rate * 2; }
    });
    req.on("end", () => {
      const sec = seen.bytes / 2 / rate;
      const text = TEXTS[seen.lang === "auto" ? "uz" : "ru"];
      res.write(JSON.stringify({ type: "final", id: 0, start: 0.5, end: Math.round((sec - 0.3) * 100) / 100, text, language: null }) + "\n");
      res.end(JSON.stringify({ type: "end", duration: sec, finals: 1 }) + "\n");
    });
  });
}
// Обычная служба (как whisper): /health без vad, /inference — multipart.
let infCalls = [];
async function fakePlain(name, text) {
  return server(async (req, res) => {
    if (req.method === "GET") { res.writeHead(200); return res.end(JSON.stringify({ status: "ok" })); }
    if (!req.url.startsWith("/inference")) { res.writeHead(404); return res.end("{}"); }
    const b = await body(req);
    const s = b.toString("latin1");
    const lang = /name="language"\r\n\r\n([^\r]*)/.exec(s)[1];
    const i = s.indexOf("RIFF");
    const rate = b.readUInt32LE(i + 24), bytes = b.readUInt32LE(i + 40);
    infCalls.push({ name, lang, rate, sec: bytes / 2 / rate });
    res.writeHead(200);
    res.end(JSON.stringify({ text: typeof text === "function" ? text(bytes / 2 / rate) : text, language: lang === "auto" ? null : lang, duration: bytes / 2 / rate, segments: [] }));
  });
}

let core, port, streamSrv, plainSrv, uzSrv;
function tasks(t) { fs.writeFileSync(path.join(root, "etc/devuz/core/tasks.json"), JSON.stringify(t)); }
async function reload(t) { tasks(t); core.kill("SIGHUP"); await new Promise((r) => setTimeout(r, 300)); }
const table = (mainUrl, extra = {}) => ({
  backends: { stt: { url: mainUrl, timeout_s: 10, streams: 2, ...extra }, "stt-uz": { url: uzSrv.url, timeout_s: 10 } },
  tasks: {
    stt: { backend: "stt", model: "stt" },
    "stt-live": { backend: "stt", model: "stt", stream: true, uz: { backend: "stt-uz", model: "stt-uz" } },
  },
});

// Поток в «Ядро»: тело кусками по 0,1 с, ответ — события.
function live(audio, q, token = TOKEN, extraHeaders = {}) {
  return new Promise((ok, bad) => {
    const req = http.request({ host: "127.0.0.1", port, method: "POST", path: `/v1/audio/stream?${q}`,
      headers: { authorization: `Bearer ${token}`, "transfer-encoding": "chunked", ...extraHeaders } }, (r) => {
      const parts = []; r.on("data", (c) => parts.push(c));
      r.on("end", () => {
        const txt = Buffer.concat(parts).toString("utf8");
        let events = []; try { events = txt.split("\n").filter(Boolean).map((l) => JSON.parse(l)); } catch { events = [{ raw: txt }]; }
        ok({ status: r.statusCode, events });
      });
    });
    req.on("error", bad);
    const rate = Number(new URLSearchParams(q).get("rate") || 16000);
    const step = rate * 2 / 10;
    let i = 0;
    const tick = () => { if (i >= audio.length) return req.end(); req.write(audio.subarray(i, i + step)); i += step; setTimeout(tick, 2); };
    tick();
  });
}

test.before(async () => {
  streamSrv = await fakeStream();
  plainSrv = await fakePlain("main", (sec) => `фраза ${sec.toFixed(1)}`);
  uzSrv = await fakePlain("uz", (sec) => `uzbek javob ${sec.toFixed(1)}`);
  for (const d of ["etc/devuz/core/apps.d", "usr/share/devuz/core", "run/devuz/box", "run/devuz/core", "var/lib/devuz/core", "var/lib/devuz/stt-words"])
    fs.mkdirSync(path.join(root, d), { recursive: true });
  const app = (t, tasks, prio) => JSON.stringify({ token_sha256: crypto.createHash("sha256").update(t).digest("hex"), tasks, priority: prio });
  fs.writeFileSync(path.join(root, "etc/devuz/core/apps.d/pbx-live.json"), app(TOKEN, ["stt-live", "stt"], "live"));
  fs.writeFileSync(path.join(root, "etc/devuz/core/apps.d/pbx.json"), app(NIGHT, ["stt"], "night"));
  tasks(table(streamSrv.url));
  port = 20000 + Math.floor(Math.random() * 20000);
  core = spawn(process.execPath, [SERVER], { env: { ...process.env, DEVUZ_CORE_ROOT: root, DEVUZ_CORE_PORT: String(port) }, stdio: ["ignore", "pipe", "pipe"] });
  let log = "";
  core.stdout.on("data", (c) => (log += c));
  for (let i = 0; i < 50 && !log.includes("слушаю 127.0.0.1"); i++) await new Promise((r) => setTimeout(r, 100));
  assert.match(log, /слушаю 127\.0\.0\.1/);
});
test.after(() => { core.kill(); streamSrv.srv.close(); plainSrv.srv.close(); uzSrv.srv.close(); fs.rmSync(root, { recursive: true, force: true }); });

test("поток: события службы идут клиенту, приоритет live, ru без повтора", async () => {
  streamSeen = []; infCalls = [];
  const audio = pcm(8000, [["s", 3.2]]);
  const { status, events } = await live(audio, "model=stt-live&language=ru&rate=8000");
  assert.equal(status, 200);
  const types = events.map((e) => e.type);
  assert.equal(types[0], "ready");
  assert.equal(types.at(-1), "end");
  assert.ok(types.filter((t) => t === "partial").length >= 2, JSON.stringify(events));
  const fin = events.find((e) => e.type === "final");
  assert.equal(fin.text, TEXTS.ru);
  assert.equal(fin.model, "stt");
  assert.equal(fin.detected, undefined); // язык задан — код не решал
  assert.equal(streamSeen[0].prio, "live");
  assert.equal(streamSeen[0].rate, 8000);
  assert.equal(streamSeen[0].bytes, audio.length); // ни байта не потеряно (и то, что пришло до ответа /health)
  assert.equal(infCalls.length, 0);
  assert.ok(Math.abs(events.at(-1).duration - 3.2) < 0.01);
});

test("поток: при auto узбекская фраза — повтор на узбекской модели звуком из потока", async () => {
  streamSeen = []; infCalls = [];
  const { events } = await live(pcm(16000, [["s", 2.6]]), "model=stt-live&language=auto&rate=16000");
  const fin = events.find((e) => e.type === "final");
  assert.equal(fin.detected, "uz");
  assert.equal(fin.model, "stt-uz");
  assert.equal(infCalls.length, 1);
  assert.equal(infCalls[0].name, "uz");
  assert.equal(infCalls[0].rate, 16000);
  // Отрезок [start, end + 0,2] = [0,5; 2,5] → 2,0 с.
  assert.ok(Math.abs(infCalls[0].sec - 2.0) < 0.02, JSON.stringify(infCalls));
  assert.equal(fin.text, "uzbek javob 2.0");
});

test("поток: свои слова клиента правят и промежуточный текст", async () => {
  fs.writeFileSync(path.join(root, "var/lib/devuz/stt-words/words.txt"), "Проектус\n");
  const { events } = await live(pcm(8000, [["s", 2.2]]), "model=stt-live&language=ru&rate=8000");
  fs.rmSync(path.join(root, "var/lib/devuz/stt-words/words.txt"));
  assert.match(events.find((e) => e.type === "partial").text, /Проектус/);
  assert.match(events.find((e) => e.type === "final").text, /Проектус/);
});

test("поток: права, задача, частота, предел потоков", async () => {
  assert.equal((await live(pcm(8000, [["s", 0.2]]), "model=stt-live&rate=8000", NIGHT)).status, 403);
  assert.equal((await live(pcm(8000, [["s", 0.2]]), "model=stt&rate=8000")).status, 400); // не потоковая
  assert.equal((await live(pcm(8000, [["s", 0.2]]), "model=stt-live&rate=44100")).status, 400);
  await reload(table(streamSrv.url, { streams: 0 }));
  assert.equal((await live(pcm(8000, [["s", 0.2]]), "model=stt-live&rate=8000")).status, 429);
  await reload(table(streamSrv.url));
});

test("служба без потока (whisper): «Ядро» режет по паузам само, только окончательные фразы", async () => {
  await reload(table(plainSrv.url));
  infCalls = [];
  const audio = pcm(8000, [["q", 0.6], ["s", 2.0], ["q", 1.0], ["s", 1.4], ["q", 0.8]]);
  const { events } = await live(audio, "model=stt-live&language=ru&rate=8000");
  const ready = events.find((e) => e.type === "ready");
  assert.equal(ready.partials, false);
  const fin = events.filter((e) => e.type === "final");
  assert.equal(fin.length, 2, JSON.stringify(events));
  assert.deepEqual(infCalls.map((c) => [c.name, c.lang, c.rate]), [["main", "ru", 8000], ["main", "ru", 8000]]);
  assert.ok(Math.abs(fin[0].start - 0.3) < 0.1 && Math.abs(fin[0].end - 2.6) < 0.1, JSON.stringify(fin[0]));
  assert.ok(Math.abs(fin[1].start - 3.3) < 0.1 && Math.abs(fin[1].end - 5.0) < 0.1, JSON.stringify(fin[1]));
  assert.equal(events.filter((e) => e.type === "partial").length, 0);
  await reload(table(streamSrv.url));
});

test("учёт: строка на поток с длительностью и фразами, без текста", async () => {
  await live(pcm(8000, [["s", 1.5]]), "model=stt-live&language=ru&rate=8000");
  await new Promise((r) => setTimeout(r, 200));
  const day = new Date().toISOString().slice(0, 10);
  const recs = fs.readFileSync(path.join(root, `var/lib/devuz/core/usage-${day}.jsonl`), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  const r = recs.filter((x) => x.stream && x.status === 200).at(-1);
  assert.equal(r.task, "stt-live");
  assert.equal(r.prio, "live");
  assert.equal(r.mode, "stream");
  assert.equal(r.finals, 1);
  assert.ok(Math.abs(r.audio_s - 1.5) < 0.11);
  assert.ok(!JSON.stringify(recs).includes("совещание"));
});

test("stt-stream: Ring, wav, lines", () => {
  const r = new S.Ring(8000, 1);
  r.push(Buffer.alloc(8000 * 2 * 1.5, 1)); // полторы секунды при ёмкости в одну
  assert.equal(r.seconds, 1.5);
  assert.equal(r.slice(0, 1.5).length, 16000); // вытесненное обрезается
  assert.equal(r.slice(1.0, 1.25).length, 4000);
  const w = S.wav(Buffer.alloc(100), 8000);
  assert.equal(w.toString("latin1", 0, 4), "RIFF");
  assert.equal(w.readUInt32LE(24), 8000);
  assert.equal(w.readUInt32LE(40), 100);
  const f = S.lines();
  assert.deepEqual(f(Buffer.from('{"a":1}\n{"b"')), [{ a: 1 }]);
  assert.deepEqual(f(Buffer.from(':2}\nмусор\n')), [{ b: 2 }]);
});
