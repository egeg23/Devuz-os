// SPDX-License-Identifier: LGPL-2.1-or-later
// Гибрид по готовым текстам моделей — тем же правилом языка, что в коробке:
// подключается сам файл «Ядра» (mkosi.extra/usr/lib/devuz/core/stt-lang.js),
// не копия.
//
// Использование: node route.js DATA RUNS OUT
//   DATA — папка prepare.py (manifest.jsonl);
//   RUNS — <модель>/<набор>/<id>.txt: gigaam-auto, gigaam-uz, rubai-uz;
//   OUT  — пишет <вариант>/<набор>/<id>.txt и route.json (что решило правило).
// Варианты:
//   hybrid-rubai — как в коробке: GigaAM (auto), узбекская или смешанная
//                  фраза — ответ rubaistt (язык uz);
//   hybrid-gigaam-uz — то же, но повтор той же GigaAM с подсказкой uz (одна
//                  модель в памяти — для сравнения);
//   oracle-rubai — язык известен заранее (русское чтение — GigaAM, остальное —
//                  rubaistt): потолок, к которому может прийти правило.
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { detect } = require(path.join(__dirname, "../../mkosi.extra/usr/lib/devuz/core/stt-lang.js"));

const [data, runs, out] = process.argv.slice(2);
const read = (m, set, id) => { try { return fs.readFileSync(path.join(runs, m, set, `${id}.txt`), "utf8"); } catch { return null; } };
const route = {};
const put = (variant, set, id, text) => {
  if (text === null) return; // нет ответа — score.py посчитает пропуск
  const d = path.join(out, variant, set);
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, `${id}.txt`), text);
};
for (const line of fs.readFileSync(path.join(data, "manifest.jsonl"), "utf8").split("\n")) {
  if (!line.trim()) continue;
  const r = JSON.parse(line);
  const g = read("gigaam-auto", r.set, r.id);
  const lang = detect(g || "").lang;
  const uz = lang === "uz" || lang === "mixed";
  const s = (route[r.set] ||= { n: 0, ru: 0, uz: 0, mixed: 0, unknown: 0 });
  s.n++; s[lang]++;
  put("hybrid-rubai", r.set, r.id, uz ? read("rubai-uz", r.set, r.id) : g);
  put("hybrid-gigaam-uz", r.set, r.id, uz ? read("gigaam-uz", r.set, r.id) : g);
  put("oracle-rubai", r.set, r.id, r.lang === "ru" ? g : read("rubai-uz", r.set, r.id));
}
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, "route.json"), JSON.stringify(route, null, 1));
for (const [k, s] of Object.entries(route)) console.log(`${k}: ${s.n} фраз — ru ${s.ru}, uz ${s.uz}, смешанных ${s.mixed}, пустых ${s.unknown}`);
