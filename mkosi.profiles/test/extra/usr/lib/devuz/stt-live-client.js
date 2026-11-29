// SPDX-License-Identifier: LGPL-2.1-or-later
// Только тестовый образ: клиент живого потока «Ядра» (договор v6), как его
// поведёт «Офис» или мост АТС, — звук в реальном времени кусками по 20 мс.
// Запуск (в контейнере Node коробки, сеть хоста):
//   node stt-live-client.js ФАЙЛ.raw ЧАСТОТА "model=stt-live&language=ru" ТОКЕН
// Пишет строку JSON: события со временем прихода (с от начала отправки) и
// задержки: от начала фразы (start по звуку) до первого промежуточного и от
// конца фразы (end по звуку) до окончательного текста.
"use strict";
const http = require("node:http");
const fs = require("node:fs");
const [file, rateS, query, token] = process.argv.slice(2);
const rate = Number(rateS);
const pcm = fs.readFileSync(file);
const t0 = process.hrtime.bigint();
const now = () => Number(process.hrtime.bigint() - t0) / 1e9;
const events = [];
const req = http.request({ host: "127.0.0.1", port: 8090, method: "POST", path: `/v1/audio/stream?${query}&rate=${rate}`,
  headers: { authorization: `Bearer ${token}`, "transfer-encoding": "chunked" } }, (r) => {
  let tail = "";
  r.on("data", (c) => {
    tail += c.toString("utf8");
    const parts = tail.split("\n"); tail = parts.pop();
    for (const l of parts) if (l.trim()) { const e = JSON.parse(l); e.t = Math.round(now() * 1000) / 1000; events.push(e); }
  });
  r.on("end", () => {
    const fin = events.filter((e) => e.type === "final");
    const lat = fin.map((f) => {
      const p = events.find((e) => e.type === "partial" && e.id === f.id);
      return { id: f.id, first_partial_s: p ? Math.round((p.t - p.start) * 100) / 100 : null, final_s: Math.round((f.t - f.end) * 100) / 100 };
    });
    console.log(JSON.stringify({ status: r.statusCode, events, latency: lat }));
  });
});
req.on("error", (e) => { console.log(JSON.stringify({ status: 0, error: e.message })); });
const step = Math.round(rate * 0.02) * 2;
let i = 0;
const tick = () => {
  if (i >= pcm.length) return req.end();
  req.write(pcm.subarray(i, i + step)); i += step;
  // Реальное время: следующий кусок — когда «наступит» его момент.
  const due = (i / 2 / rate) - now();
  setTimeout(tick, Math.max(0, due * 1000));
};
tick();
