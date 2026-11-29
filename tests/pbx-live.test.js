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
  fs.writeFileSync(path.join(dir, "calls.env"), "RETENTION_DAYS=30\nSTT_LANGUAGE=uz\n");
  global.srv = await B.bridge({ port: 0, coreSocket: coreSock, tokenFile: path.join(dir, "token"), calls: path.join(dir, "calls"), envFile: path.join(dir, "calls.env"), log: () => {} });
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
  assert.equal((fs.statSync(file).mode & 0o777), 0o600);
  const ev = fs.readFileSync(path.join(dir, "calls/events/2026-11-29.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(ev.length, 1);
  assert.deepEqual([ev[0].event, ev[0].id, ev[0].path], ["live", id, `live/2026-11-29/${id}.jsonl`]);
});

test("чужой UUID — соединение закрыто, в «Ядро» ничего", async () => {
  seen = [];
  await new Promise((ok) => {
    const s = net.connect(global.srv.address().port, "127.0.0.1", () => s.write(frame(1, Buffer.alloc(16, 0xff))));
    s.on("close", ok);
  });
  assert.equal(seen.length, 0);
});
