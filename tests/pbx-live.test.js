// SPDX-License-Identifier: LGPL-2.1-or-later
// Мост живого суфлёра без АТС: разбор UUID и кадров AudioSocket, поток в
// поддельное «Ядро» на сокете, реплики и событие для «Офиса».
// Запуск: node --test tests/pbx-live.test.js (секунды).
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const net = require("node:net");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const B = require("../mkosi.extra/usr/lib/devuz/pbx-live/bridge.js");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pbx-live-"));
const coreSock = path.join(dir, "core.sock");
let seen = [];

// UUID так же, как его собирает план набора (pbx-setup, контекст devuz-live).
function uuidFor(side, dirn, id) {
  const [ymd, hms, n] = id.split("-");
  const d = (`${side}${dirn}${String(n.length).padStart(2, "0")}${ymd}${hms}${n}` + "0".repeat(32)).slice(0, 32);
  return Buffer.from(d, "hex");
}
const frame = (kind, data) => { const h = Buffer.alloc(3); h[0] = kind; h.writeUInt16BE(data.length, 1); return Buffer.concat([h, data]); };

test.before(async () => {
  // Поддельное «Ядро»: на каждую секунду звука — partial, в конце — final.
  const core = http.createServer((req, res) => {
    const s = { url: req.url, auth: req.headers.authorization, bytes: 0 };
    seen.push(s);
    res.writeHead(200, { "content-type": "application/x-ndjson" });
    res.write('{"type":"ready","partials":true}\n');
    let next = 16000;
    req.on("data", (c) => { s.bytes += c.length; while (s.bytes >= next) { res.write(JSON.stringify({ type: "partial", id: 0, start: 0.4, text: "алло" }) + "\n"); next += 16000; } });
    req.on("end", () => {
      res.write(JSON.stringify({ type: "final", id: 0, start: 0.4, end: 2.1, text: "алло, здравствуйте", language: null, model: "stt", detected: "ru" }) + "\n");
      res.end('{"type":"end","duration":2.5,"finals":1}\n');
    });
  });
  await new Promise((ok) => core.listen(coreSock, ok));
  fs.writeFileSync(path.join(dir, "token"), "tok123\n");
  fs.mkdirSync(path.join(dir, "marks"), { mode: 0o700 });
  fs.writeFileSync(path.join(dir, "calls.env"), "RETENTION_DAYS=30\nSTT_LANGUAGE=uz\n");
  global.srv = await B.bridge({ port: 0, coreSocket: coreSock, tokenFile: path.join(dir, "token"), calls: path.join(dir, "calls"), envFile: path.join(dir, "calls.env"), marks: path.join(dir, "marks"), log: () => {} });
  global.core = core;
});
test.after(() => { global.srv.close(); global.core.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test("UUID: номер звонка, голос, направление; чужой — нет", () => {
  const id = "20261129-143005-173287123412";
  const u = B.uuidText(uuidFor(1, 1, id));
  assert.match(u, /^[0-9]{8}-[0-9]{4}-[0-9]{4}-[0-9]{4}-[0-9]{12}$/);
  assert.deepEqual(B.uuidInfo(u), { side: 1, direction: "in", id, date: "2026-11-29" });
  assert.equal(B.roleOf("in", 1), "client");
  assert.equal(B.roleOf("in", 2), "operator");
  assert.equal(B.roleOf("out", 1), "operator");
  assert.equal(B.roleOf("internal", 2), "callee");
  assert.equal(B.uuidInfo("ffffffff-ffff-ffff-ffff-ffffffffffff"), null);
  assert.equal(B.uuidInfo(B.uuidText(uuidFor(3, 1, id))), null);
  assert.equal(B.uuidInfo("1101" + "2026112914300517".padEnd(28, "0") + "1"), null); // хвост не нули
});

test("кадры AudioSocket режутся как угодно", () => {
  const f = B.frames();
  const all = Buffer.concat([frame(1, Buffer.alloc(16, 0x11)), frame(0x10, Buffer.alloc(320, 1)), frame(0, Buffer.alloc(0))]);
  const got = [];
  for (let i = 0; i < all.length; i += 7) got.push(...f(all.subarray(i, i + 7)));
  assert.deepEqual(got.map((x) => [x.kind, x.data.length]), [[1, 16], [0x10, 320], [0, 0]]);
});

test("звонок: два голоса → поток в «Ядро», реплики и одно событие live", async () => {
  seen = [];
  const id = "20261129-143005-1732871234";
  const port = global.srv.address().port;
  const send = (side) => new Promise((ok) => {
    const s = net.connect(port, "127.0.0.1", () => {
      s.write(frame(1, uuidFor(side, 1, id)));
      let n = 0;
      const tick = () => {
        if (n++ < 125) { s.write(frame(0x10, Buffer.alloc(320, side))); setTimeout(tick, 1); } // 2,5 с по 20 мс
        else { s.write(frame(0, Buffer.alloc(0))); }
      };
      tick();
    });
    s.on("close", ok);
  });
  await Promise.all([send(1), send(2)]);
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(seen.length, 2);
  for (const s of seen) {
    assert.equal(s.auth, "Bearer tok123");
    assert.match(s.url, /^\/v1\/audio\/stream\?model=stt-live&language=uz&rate=8000$/);
    assert.equal(s.bytes, 125 * 320);
  }
  const file = path.join(dir, "calls/live/2026-11-29", `${id}.jsonl`);
  const recs = fs.readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  const fin = recs.filter((r) => r.kind === "final");
  assert.deepEqual(fin.map((r) => r.speaker).sort(), ["client", "operator"]);
  assert.equal(fin[0].text, "алло, здравствуйте");
  assert.equal(fin[0].end, 2.1);
  assert.ok(recs.some((r) => r.kind === "partial" && r.text === "алло"));
  assert.ok(recs.every((r) => r.event === "live" && r.id === id && r.t0 && r.at));
  assert.ok(recs.every((r) => !("ext" in r))); // без метки — как в v6
  assert.equal((fs.statSync(file).mode & 0o777), 0o600);
  const ev = fs.readFileSync(path.join(dir, "calls/events/2026-11-29.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(ev.length, 1);
  assert.deepEqual([ev[0].event, ev[0].id, ev[0].path], ["live", id, `live/2026-11-29/${id}.jsonl`]);
  assert.ok(!("ext" in ev[0]) && !("exts" in ev[0]));
});

// Метка внутреннего номера — так же, как её кладёт план набора (v6.1).
const mark = (side, dirn, id, ext) => fs.writeFileSync(path.join(dir, "marks", B.uuidText(uuidFor(side, dirn, id))), ext + "\n");
// Один голос: UUID, 1 с звука, отбой. Перед UUID — пауза, если нужен порядок.
function voice(side, dirn, id) {
  return new Promise((ok) => {
    const s = net.connect(global.srv.address().port, "127.0.0.1", () => {
      s.write(frame(1, uuidFor(side, dirn, id)));
      let n = 0;
      const tick = () => {
        if (n++ < 50) { s.write(frame(0x10, Buffer.alloc(320, side))); setTimeout(tick, 1); }
        else s.write(frame(0, Buffer.alloc(0)));
      };
      tick();
    });
    s.on("close", ok);
  });
}
const readJsonl = (f) => fs.readFileSync(f, "utf8").trim().split("\n").map((l) => JSON.parse(l));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test("v6.1: входящий — ext ответившего в его репликах и в событии, у клиента нет", async () => {
  const id = "20261130-101500-17644000011";
  mark(2, 1, id, "101");
  const a = voice(1, 1, id); await sleep(50); // клиент — сразу, телефон — после ответа
  const b = voice(2, 1, id);
  await Promise.all([a, b]); await sleep(300);
  const recs = readJsonl(path.join(dir, "calls/live/2026-11-30", `${id}.jsonl`));
  assert.ok(recs.some((r) => r.speaker === "operator"));
  assert.ok(recs.filter((r) => r.speaker === "operator").every((r) => r.ext === "101"));
  assert.ok(recs.filter((r) => r.speaker === "client").every((r) => !("ext" in r)));
  const ev = readJsonl(path.join(dir, "calls/events/2026-11-30.jsonl")).filter((e) => e.id === id);
  assert.equal(ev.length, 2); // первый голос без номера, потом — ответил 101
  assert.ok(!("ext" in ev[0]) && !("exts" in ev[0]));
  assert.deepEqual([ev[1].event, ev[1].ext, ev[1].exts, ev[1].path], ["live", "101", ["101"], `live/2026-11-30/${id}.jsonl`]);
  assert.deepEqual(fs.readdirSync(path.join(dir, "marks")), []); // метки прочитаны и убраны
});

test("v6.1: внутренний 101 → 102 — у каждой стороны свой ext, exts — оба", async () => {
  const id = "20261130-101600-17644000012";
  mark(1, 3, id, "101"); mark(2, 3, id, "102");
  const a = voice(1, 3, id); await sleep(50);
  const b = voice(2, 3, id);
  await Promise.all([a, b]); await sleep(300);
  const recs = readJsonl(path.join(dir, "calls/live/2026-11-30", `${id}.jsonl`));
  const by = (sp) => recs.filter((r) => r.speaker === sp);
  assert.ok(by("caller").length && by("callee").length);
  assert.ok(by("caller").every((r) => r.ext === "101"));
  assert.ok(by("callee").every((r) => r.ext === "102"));
  const ev = readJsonl(path.join(dir, "calls/events/2026-11-30.jsonl")).filter((e) => e.id === id);
  assert.deepEqual(ev.map((e) => [e.ext, e.exts]), [["101", ["101"]], ["101", ["101", "102"]]]);
});

test("v6.1: метка с мусором и старые метки — номера нет, старое убрано", () => {
  const m = path.join(dir, "marks");
  const u = "1101" + "0".repeat(28);
  fs.writeFileSync(path.join(m, u), "../etc\n");
  fs.writeFileSync(path.join(m, "old"), "101\n");
  const t = (Date.now() - 2 * 3600e3) / 1000; fs.utimesSync(path.join(m, "old"), t, t);
  fs.writeFileSync(path.join(m, "fresh"), "102\n");
  assert.equal(B.takeExt(m, u), null);
  assert.equal(B.takeExt(m, "nope"), null);
  assert.deepEqual(fs.readdirSync(m), ["fresh"]);
  fs.writeFileSync(path.join(m, "x"), "099\n"); assert.equal(B.takeExt(m, "x"), null);
  assert.equal(B.takeExt(m, "fresh"), "102");
});

test("чужой UUID — соединение закрыто, в «Ядро» ничего", async () => {
  seen = [];
  await new Promise((ok) => {
    const s = net.connect(global.srv.address().port, "127.0.0.1", () => s.write(frame(1, Buffer.alloc(16, 0xff))));
    s.on("close", ok);
  });
  assert.equal(seen.length, 0);
});
