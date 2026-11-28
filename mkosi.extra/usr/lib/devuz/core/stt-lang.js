// SPDX-License-Identifier: LGPL-2.1-or-later
// Язык фразы по готовому тексту — для режима «две модели речи» в «Ядре»
// (server.js): русское оставляем основной модели (GigaAM), узбекское и
// смешанное повторяем на узбекской (whisper, rubaistt). Только код, без
// модели: латиница узбекского, буквы oʻ/gʻ, узбекская кириллица (ў қ ғ ҳ) и
// частые узбекские слова.
//
// Тот же файл считает гибрид в замере (tools/stt-hybrid/route.mjs) — правило в
// коробке и в замере одно. Правишь правило — перезапусти замер
// (Actions → stt-hybrid): тексты моделей там в кэше, пересчёт — минуты.
//
// detect(text) → { lang, words, uz, lat, ru }
//   lang: "ru" | "uz" | "mixed" | "unknown"
//   uz  — слов с явным узбекским признаком,
//   lat — прочих слов латиницей (узбекские без признака или чужие имена),
//   ru  — слов кириллицей без узбекского признака.
"use strict";

// Частые узбекские слова: служебные, местоимения, «есть/нет», вежливость,
// счёт. Только такие, что не совпадают с русскими словами (нет «да», «он»,
// «бор» — бор есть и в русском, но кириллицей мы его русским и не считаем).
const UZ_LAT = new Set(("va bu shu u men sen biz siz ular ham bilan uchun lekin ammo yoki agar " +
  "bor yoq kerak emas edi ekan bolsa boladi qilib qilish qildi qiladi endi hozir keyin " +
  "oldin yana juda kop ozi nima nega qanday qachon qayer qayerda qaysi kim mana ana hammasi " +
  "rahmat assalomu alaykum salom xayr yaxshi ha mayli albatta aka opa uka singil " +
  "bir ikki uch tort besh olti yetti sakkiz toqqiz on yuz ming soat kun bugun ertaga kecha " +
  "narsa gap ish uy pul vaqt joy odam deb dedi degan aytdi ayt keladi ketdi borib kelib").split(" "));
const UZ_CYR = new Set(("ва бу шу у мен сен биз сиз улар ҳам билан учун лекин аммо ёки агар " +
  "бор йўқ керак эмас эди экан бўлса бўлади қилиб қилиш нима нега қандай қачон қаерда қайси " +
  "ким мана ана ҳаммаси раҳмат ассалому алайкум салом хайр яхши ҳа майли албатта ака опа " +
  "бир икки уч тўрт беш олти етти саккиз тўққиз ўн юз минг соат кун бугун эртага кеча " +
  "нарса гап иш уй пул вақт жой одам деб деди деган айтди келади кетди").split(" "));
// В русских словах нет: «у», «бор», «ака», «опа»… кириллицей спорные — их
// узбекскими считаем только рядом с другими признаками (см. WEAK_CYR).
const WEAK_CYR = new Set(["у", "бор", "ака", "опа", "уй", "иш", "ким", "кеча", "мана", "она",
  "кун", "бир", "уч", "мен", "биз", "сен", "шу", "бу", "ва", "ҳа", "ана", "минг", "соат", "гап"]);

const APOS = /[ʻʼ’‘`'´]/g;
const CYR = /[Ѐ-ӿ]/;
const LAT = /[a-z]/;

function words(text) {
  return String(text || "").normalize("NFC").toLowerCase()
    .split(/[^\p{L}ʻʼ’‘`'´-]+/u).map((w) => w.replace(/^[-ʻʼ’‘`'´]+|[-ʻʼ’‘`'´]+$/g, ""))
    .filter((w) => /\p{L}/u.test(w));
}

// "uz" — явный узбекский признак; "lat" — латиница без признака; "ru" —
// кириллица без признака; "wcyr" — спорное кириллическое слово.
function kind(w) {
  if (CYR.test(w)) {
    if (/[ўқғҳ]/.test(w)) return "uz";
    if (WEAK_CYR.has(w)) return "wcyr";
    return UZ_CYR.has(w) ? "uz" : "ru";
  }
  if (!LAT.test(w)) return null; // другие алфавиты не считаем
  if (/[og][ʻʼ’‘`'´]/.test(w)) return "uz"; // oʻ, gʻ (и o', g‘ — как ни напиши)
  const bare = w.replace(APOS, "").replace(/-/g, "");
  if (UZ_LAT.has(bare)) return "uz";
  return "lat";
}

function detect(text) {
  let uz = 0, lat = 0, ru = 0, wcyr = 0;
  for (const w of words(text)) {
    const k = kind(w);
    if (k === "uz") uz++; else if (k === "lat") lat++; else if (k === "ru") ru++; else if (k === "wcyr") wcyr++;
  }
  // Спорные кириллические — узбекские, если рядом есть явный признак, иначе русские.
  if (uz > 0) uz += wcyr; else ru += wcyr;
  const n = uz + lat + ru;
  if (!n) return { lang: "unknown", words: 0, uz, lat, ru };
  const share = (uz + lat) / n;
  let lang = "ru";
  // GigaAM пишет русские слова кириллицей, узбекские — латиницей: фраза почти
  // вся латиницей (или узбекской кириллицей) — узбекская.
  if (share >= 0.6) lang = "uz";
  // Смешанная — нужен явный узбекский признак; одно-два латинских имени
  // (бренд, сайт) в русской фразе её узбекской не делают.
  else if ((uz >= 1 && share >= 0.2) || (lat >= 3 && share >= 0.3)) lang = "mixed";
  return { lang, words: n, uz, lat, ru };
}

// Нужна ли узбекская модель: узбекская или смешанная фраза.
function wantsUz(text) { const l = detect(text).lang; return l === "uz" || l === "mixed"; }

module.exports = { detect, wantsUz, words };
