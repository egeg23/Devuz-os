// SPDX-License-Identifier: LGPL-2.1-or-later
// Мост живого суфлёра (devuz-svc-pbx-live, договор v6): голос идущего
// звонка из АТС → «Ядро» (живой поток, задача stt-live) → реплики для
// «Офиса» в дописываемый файл.
//
//  * АТС отдаёт голос по AudioSocket (протокол Asterisk: кадр = вид 1 байт,
//    длина 2 байта big-endian, данные): каждый голос звонка — своё
//    соединение на 127.0.0.1:9092 (только петля, наружу ничего). Первый
//    кадр — 0x01 UUID: в нём зашиты номер звонка, голос и направление
//    (uuidInfo); дальше 0x10 — 20 мс звука, PCM s16le 8 кГц; 0x00 — отбой.
//    Голос снимает ChanSpy (только то, что говорит этот канал) — сам звонок
//    мост не трогает и ничего в него не шлёт.
//  * Внутренний номер (договор v6.1): план набора перед AudioSocket кладёт
//    метку /run/devuz/pbx-live/<UUID> с номером телефона этого голоса
//    (100–999; голос оператора связи — без метки). Мост читает её и
//    удаляет; номер идёт полем ext в каждую реплику голоса и в событие
//    «live» (exts — все номера звонка; новый номер — событие ещё раз).
//    Метки нет — поля нет, как в v6.
//  * В «Ядро» — по сокету /run/devuz/core/core.sock своим токеном
//    (/etc/devuz/pbx-live/core-token, задача stt-live, приоритет live).
//  * Реплики — /var/lib/devuz/calls/live/<ГГГГ-ММ-ДД>/<id>.jsonl, строка на
//    событие; первая реплика звонка — строка {"event":"live"} в
//    events/<ГГГГ-ММ-ДД>.jsonl, чтобы «Офис» узнал о живом звонке.
// Текст разговоров в журнал не пишем — только номера звонков и числа.
// Node без пакетов; проверка без АТС — tests/pbx-live.test.js.
"use strict";
const net = require("node:net");
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");

const KIND = { HANGUP: 0x00, ID: 0x01, DTMF: 0x03, AUDIO: 0x10, ERROR: 0xff };
const DIRS = { 1: "in", 2: "out", 3: "internal" };

// UUID AudioSocket (32 шестнадцатеричные цифры, только цифры 0–9):
//   [голос 1|2][направление 1|2|3][длина N, 2 цифры][ГГГГММДДЧЧММСС][N][нули]
// голос 1 — того канала, что звонит (rx записи), 2 — ответившего (tx);
// номер звонка = ГГГГММДД-ЧЧММСС-N, как у записей (договор v5).
function uuidInfo(uuid) {
  const d = String(uuid).replace(/-/g, "");
  if (!/^[0-9]{32}$/.test(d)) return null;
  const side = d[0], dir = DIRS[d[1]], len = Number(d.slice(2, 4));
  if (!/^[12]$/.test(side) || !dir || len < 1 || len > 14 || /[1-9]/.test(d.slice(18 + len))) return null;
  const ts = d.slice(4, 18), n = d.slice(18, 18 + len);
  return { side: Number(side), direction: dir, id: `${ts.slice(0, 8)}-${ts.slice(8)}-${n}`, date: `${ts.slice(0, 4)}-${ts.slice(4, 6)}-${ts.slice(6, 8)}` };
}
function roleOf(direction, side) {
  const r = { in: ["client", "operator"], out: ["operator", "client"], internal: ["caller", "callee"] }[direction];
  return r[side - 1];
}
function uuidText(b) {
  const h = b.toString("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

// Разбор кадров AudioSocket из потока байт.
function frames() {
  let buf = Buffer.alloc(0);
  return (chunk) => {
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
    const out = [];
    while (buf.length >= 3) {
      const len = buf.readUInt16BE(1);
      if (buf.length < 3 + len) break;
      out.push({ kind: buf[0], data: buf.subarray(3, 3 + len) });
      buf = buf.subarray(3 + len);
    }
    return out;
  };
}

// Метка внутреннего номера голоса: читаем один раз и удаляем. Старые метки
// (голос так и не пришёл) убираются тут же — через час.
const EXT = /^[1-9][0-9]{2}$/;
function takeExt(marks, uuid) {
  let ext = null;
  const f = path.join(marks, uuid);
  try { const v = fs.readFileSync(f, "utf8").trim(); if (EXT.test(v)) ext = v; } catch {}
  try { fs.unlinkSync(f); } catch {}
  try {
    const old = Date.now() - 3600e3;
    for (const n of fs.readdirSync(marks)) {
      const g = path.join(marks, n);
      try { if (fs.statSync(g).mtimeMs < old) fs.unlinkSync(g); } catch {}
    }
  } catch {}
  return ext;
}

function readLang(envFile) {
  try {
    const m = /^STT_LANGUAGE=(auto|ru|uz|en)$/m.exec(fs.readFileSync(envFile, "utf8"));
    return m ? m[1] : "auto";
  } catch { return "auto"; }
}

function lines() {
  let tail = "";
  return (c) => {
    tail += c.toString("utf8");
    const p = tail.split("\n"); tail = p.pop();
    const out = [];
    for (const l of p) { if (!l.trim()) continue; try { out.push(JSON.parse(l)); } catch {} }
    return out;
  };
}

function bridge(opts) {
  const o = {
    port: 9092, host: "127.0.0.1", coreSocket: "/run/devuz/core/core.sock",
    tokenFile: "/etc/devuz/pbx-live/core-token", calls: "/var/lib/devuz/calls",
    envFile: "/run/devuz/pbx-calls/calls.env", marks: "/run/devuz/pbx-live", log: (...a) => console.log("DEVUZ-PBX-LIVE", ...a), ...opts,
  };
  const append = (file, obj) => fs.appendFileSync(file, JSON.stringify(obj) + "\n", { mode: 0o600 });
  // Номера звонка, о которых «Офис» уже знает: id → { exts, voices }.
  const known = new Map();
  const liveEvent = (info, at) => {
    const k = known.get(info.id);
    const ev = { event: "live", id: info.id, date: info.date, path: `live/${info.date}/${info.id}.jsonl`, at };
    if (k && k.exts.length) Object.assign(ev, { ext: k.exts[0], exts: [...k.exts] });
    fs.mkdirSync(path.join(o.calls, "events"), { recursive: true, mode: 0o700 });
    append(path.join(o.calls, "events", `${info.date}.jsonl`), ev);
  };

  function onConn(sock) {
    const parse = frames();
    let info = null, up = null, file = null, t0 = null, bytes = 0, finals = 0, ended = false;
    const finish = (why) => {
      if (ended) return; ended = true;
      if (up && !up.destroyed) up.end();
      if (info) {
        const k = known.get(info.id);
        if (k && --k.voices <= 0) known.delete(info.id);
      }
      if (info) o.log(`звонок ${info.id} голос ${info.role}: ${(bytes / 16000).toFixed(1)} с звука, фраз ${finals} (${why})`);
    };
    const start = (uuid) => {
      info = uuidInfo(uuid);
      if (!info) { o.log("ERROR чужой UUID — соединение закрыто"); return sock.destroy(); }
      info.role = roleOf(info.direction, info.side);
      info.ext = takeExt(o.marks, uuid);
      t0 = new Date();
      let k = known.get(info.id);
      if (!k) known.set(info.id, k = { exts: [], voices: 0 });
      k.voices++;
      const newExt = !!info.ext && !k.exts.includes(info.ext);
      if (newExt) k.exts.push(info.ext);
      const dir = path.join(o.calls, "live", info.date);
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      file = path.join(dir, `${info.id}.jsonl`);
      let first = false;
      try { fs.closeSync(fs.openSync(file, "wx", 0o600)); first = true; } catch {} // первый голос звонка
      // Событие — при первом голосе звонка и ещё раз, когда пришёл голос с
      // новым внутренним номером (входящий: ответил телефон).
      if (first || newExt) {
        try { liveEvent(info, t0.toISOString()); } catch (e) { o.log("ERROR запись события:", e.message); }
      }
      let token = "";
      try { token = fs.readFileSync(o.tokenFile, "utf8").trim(); } catch {}
      const q = new URLSearchParams({ model: "stt-live", language: readLang(o.envFile), rate: "8000" });
      up = http.request({ socketPath: o.coreSocket, method: "POST", path: `/v1/audio/stream?${q}`,
        headers: { authorization: `Bearer ${token}`, "transfer-encoding": "chunked", "content-type": "application/octet-stream" } }, (r) => {
        if (r.statusCode !== 200) {
          o.log(`ERROR «Ядро» ответило ${r.statusCode} на поток звонка ${info.id}`);
          r.resume(); return;
        }
        const parseEv = lines();
        r.on("data", (c) => {
          for (const ev of parseEv(c)) {
            if (ev.type !== "partial" && ev.type !== "final") {
              if (ev.type === "error") o.log(`ERROR поток звонка ${info.id}: ${String(ev.error).slice(0, 200)}`);
              continue;
            }
            if (ev.type === "final") finals++;
            const rec = { event: "live", kind: ev.type, id: info.id, speaker: info.role, ...(info.ext ? { ext: info.ext } : {}), n: ev.id, t0: t0.toISOString(), start: ev.start };
            if (ev.type === "final") Object.assign(rec, { end: ev.end, language: ev.language ?? null, model: ev.model, ...(ev.detected ? { detected: ev.detected } : {}) });
            rec.text = ev.text;
            rec.at = new Date().toISOString();
            try { append(file, rec); } catch (e) { o.log("ERROR запись реплики:", e.message); }
          }
        });
      });
      up.on("error", (e) => o.log(`ERROR «Ядро» недоступно (${info.id}): ${e.message}`));
    };
    sock.on("data", (c) => {
      for (const f of parse(c)) {
        if (f.kind === KIND.ID && !info && f.data.length === 16) start(uuidText(f.data));
        else if (f.kind === KIND.AUDIO && up && !up.destroyed) { bytes += f.data.length; up.write(f.data); }
        else if (f.kind === KIND.HANGUP) { finish("отбой"); sock.end(); }
        else if (f.kind === KIND.ERROR) { finish("ошибка АТС"); sock.end(); }
      }
    });
    sock.on("end", () => finish("конец"));
    sock.on("error", () => finish("обрыв"));
    sock.on("close", () => finish("закрыто"));
    sock.setTimeout(120000, () => { finish("тишина 2 мин"); sock.destroy(); });
  }

  const srv = net.createServer(onConn);
  return new Promise((ok) => srv.listen(o.port, o.host, () => { o.log(`слушаю ${o.host}:${srv.address().port}`); ok(srv); }));
}

module.exports = { uuidInfo, roleOf, uuidText, frames, bridge, takeExt, KIND };

if (require.main === module) {
  bridge({ port: Number(process.env.LIVE_PORT) || 9092 });
  process.on("SIGTERM", () => process.exit(0));
}
