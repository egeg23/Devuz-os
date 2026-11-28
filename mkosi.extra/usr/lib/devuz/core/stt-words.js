// SPDX-License-Identifier: LGPL-2.1-or-later
// Свои слова клиента для распознавания речи: название компании, товары,
// улицы, имена врачей. Список пишет «Офис» в /var/lib/devuz/stt-words/words.txt
// (по слову или фразе в строке, договор v4 в docs/plans/week-06.md); «Ядро»
// читает его при каждой записи (перечитывает, только если файл поменялся).
//
// Как применяется (server.js):
//   - whisper — подсказка: поле prompt запроса whisper-server (v1.9.5) с
//     carry_initial_prompt=true, чтобы подсказка была у каждого 30-секундного
//     окна, а не только у первого. whisper-server берёт из подсказки не больше
//     половины текстового окна модели (224 токена) и режет начало — поэтому
//     подсказку ограничиваем сами (PROMPT_MAX) целыми словами;
//   - любой движок (GigaAM подсказок не принимает) — исправление кодом после
//     распознавания: слово ответа, близкое по написанию к слову списка (с
//     учётом кириллицы и латиницы), заменяется словом списка. Порог строгий —
//     обычную речь не портим: короткие слова — только точное совпадение после
//     перевода в латиницу, частые слова не трогаем совсем, слово длиннее
//     слова списка (с окончанием: «на Чиланзаре») — тоже.
"use strict";
const fs = require("node:fs");

const WORDS_FILE = "/var/lib/devuz/stt-words/words.txt";
const MAX_LINES = 200; // строк в списке
const MAX_LEN = 48; // знаков в строке
const MAX_PARTS = 4; // слов в одной строке (фраза: «Мирзо Улугбек»)
const FILE_LIMIT = 64 << 10;
const PROMPT_MAX = 200; // знаков подсказки whisper (~ до 150 токенов даже кириллицей)

const CYR = {
  "а": "a", "б": "b", "в": "v", "г": "g", "д": "d", "е": "e", "ё": "yo", "ж": "j",
  "з": "z", "и": "i", "й": "y", "к": "k", "л": "l", "м": "m", "н": "n", "о": "o",
  "п": "p", "р": "r", "с": "s", "т": "t", "у": "u", "ф": "f", "х": "x", "ц": "ts",
  "ч": "ch", "ш": "sh", "щ": "sh", "ъ": "", "ы": "i", "ь": "", "э": "e", "ю": "yu",
  "я": "ya", "ў": "o", "қ": "q", "ғ": "g", "ҳ": "h",
};
// Перевод в латиницу и сглаживание того, что пишут по-разному: q/k, x/h, w/v.
function norm(s) {
  let t = String(s).normalize("NFC").toLowerCase();
  t = [...t].map((c) => (c in CYR ? CYR[c] : c)).join("");
  return t.replace(/[ʻʼ’‘`'´\-\s]/g, "").replace(/q/g, "k").replace(/x/g, "h").replace(/w/g, "v");
}

// Частые слова, которые не заменяем, даже если похожи на слово из списка.
const COMMON = new Set(("и в во не что он на я с со как а то все она так его но да ты к у же вы за бы по " +
  "только ее мне было вот от меня еще нет о из ему теперь когда даже ну вдруг ли если уже или ни быть " +
  "был него до вас нибудь опять уж вам ведь там потом себя ничего ей может они тут где есть надо ней " +
  "для мы тебя их чем была сам чтоб без будто чего раз тоже себе под будет ж тогда кто этот того потому " +
  "этого какой совсем ним здесь этом один почти мой тем чтобы нее сейчас были куда зачем всех никогда " +
  "можно при наконец два об другой хоть после над больше тот через эти нас про всего них какая много " +
  "разве три эту моя впрочем хорошо свою этой перед иногда лучше чуть том нельзя такой им более всегда " +
  "конечно всю между здравствуйте спасибо пожалуйста хорошо завтра сегодня вчера деньги цена скидка " +
  "заказ доставка адрес телефон врач запись приём прием время работа клиника магазин улица " +
  "va bu shu u men sen biz siz ular ham bilan uchun lekin yoki agar bor yoq kerak emas edi " +
  "rahmat salom yaxshi ertaga bugun kecha narx pul manzil telefon shifokor").split(" ").map(norm));

// Первая буква для отбора кандидатов: гласные, которые путают алфавиты, — одна.
function first(key) { const c = key[0]; return "aou".includes(c) ? "a" : "ei".includes(c) ? "i" : c; }

// Взвешенная правка: гласные, которые путают кириллица и латиница
// (Ташкент/Toshkent), — полшага.
const NEAR = new Set(["oa", "ao", "ei", "ie", "uo", "ou"]);
function dist(a, b, cap) {
  if (Math.abs(a.length - b.length) > cap) return cap + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      const x = a[i - 1], y = b[j - 1];
      const sub = x === y ? 0 : NEAR.has(x + y) ? 0.5 : 1;
      cur.push(Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + sub));
      best = Math.min(best, cur[j]);
    }
    if (best > cap) return cap + 1;
    prev = cur;
  }
  return prev[b.length];
}

// Сколько правок допускаем для слова длины L (в латинице, без пробелов).
function allowed(L) { return L >= 8 ? 2 : L >= 5 ? 1 : 0; }

// Разбор списка: пустые и «#…» строки пропускаем, лишнее отбрасываем молча
// (строка длиннее MAX_LEN, больше MAX_PARTS слов, странные знаки).
function parse(text) {
  const out = []; const seen = new Set();
  for (const raw of String(text || "").split(/\r?\n/)) {
    const line = raw.normalize("NFC").replace(/\s+/g, " ").trim();
    if (!line || line.startsWith("#") || line.length > MAX_LEN) continue;
    if (!/^[\p{L}\p{N}][\p{L}\p{N} ʻʼ’‘'.&-]*$/u.test(line)) continue;
    const parts = line.split(" ");
    if (parts.length > MAX_PARTS) continue;
    const key = norm(line);
    if (key.length < 3 || seen.has(key)) continue;
    seen.add(key);
    out.push({ text: line, key, parts: parts.length, first: first(key) });
    if (out.length >= MAX_LINES) break;
  }
  return out;
}

let cache = { mtime: -1, size: -1, list: [] };
function load(file = WORDS_FILE) {
  let st;
  try { st = fs.statSync(file); } catch { cache = { mtime: -1, size: -1, list: [] }; return []; }
  if (!st.isFile() || st.size > FILE_LIMIT) return [];
  if (st.mtimeMs === cache.mtime && st.size === cache.size && cache.file === file) return cache.list;
  let list = [];
  try { list = parse(fs.readFileSync(file, "utf8")); } catch {}
  cache = { file, mtime: st.mtimeMs, size: st.size, list };
  return list;
}

// Подсказка whisper: слова через запятую, целиком, не длиннее PROMPT_MAX.
function prompt(list) {
  let s = "";
  for (const e of list) {
    const next = s ? `${s}, ${e.text}` : e.text;
    if (next.length > PROMPT_MAX) break;
    s = next;
  }
  return s;
}

const TOKEN = /[\p{L}\p{N}][\p{L}\p{N}ʻʼ’‘'-]*/gu;

// Исправить текст по списку. Возвращает новый текст (или тот же).
function correct(text, list) {
  text = String(text || "");
  if (!list.length || !text) return text;
  const toks = [...text.matchAll(TOKEN)].map((m) => ({ s: m.index, e: m.index + m[0].length, w: m[0] }));
  const maxParts = Math.max(...list.map((x) => x.parts));
  let out = ""; let pos = 0;
  for (let i = 0; i < toks.length;) {
    let hit = null;
    for (let k = Math.min(maxParts, toks.length - i); k >= 1 && !hit; k--) {
      // Фраза из k слов — только если между ними одни пробелы.
      let ok = true;
      for (let j = i + 1; j < i + k; j++) if (!/^ +$/.test(text.slice(toks[j - 1].e, toks[j].s))) { ok = false; break; }
      if (!ok) continue;
      const span = text.slice(toks[i].s, toks[i + k - 1].e);
      const key = norm(span);
      if (!key) continue;
      let best = null;
      for (const e of list) {
        if (e.parts !== k || e.first !== first(key)) continue;
        const cap = allowed(e.key.length);
        // Ответ длиннее слова из списка — скорее всего, то же слово с окончанием
        // («на Чиланзаре»): не трогаем, иначе испортим падеж.
        if (key.length > e.key.length || e.key.length - key.length > cap) continue;
        const d = e.key === key ? 0 : cap ? dist(key, e.key, cap) : cap + 1;
        if (d > cap) continue;
        // Частое слово заменяем только при точном совпадении (это то же слово).
        if (d > 0 && k === 1 && COMMON.has(key)) continue;
        if (!best || d < best.d) best = { d, e };
      }
      if (best) hit = { k, e: best.e, span };
    }
    if (hit) {
      out += text.slice(pos, toks[i].s) + (hit.span === hit.e.text ? hit.span : hit.e.text);
      pos = toks[i + hit.k - 1].e;
      i += hit.k;
    } else i++;
  }
  return out + text.slice(pos);
}

module.exports = { WORDS_FILE, MAX_LINES, MAX_LEN, PROMPT_MAX, parse, load, prompt, correct, norm };
