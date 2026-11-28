// SPDX-License-Identifier: LGPL-2.1-or-later
// Язык фразы (core/stt-lang.js) и свои слова клиента (core/stt-words.js):
// node --test tests/stt-text.test.js
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const core = path.join(__dirname, "../mkosi.extra/usr/lib/devuz/core");
const { detect, wantsUz } = require(path.join(core, "stt-lang.js"));
const W = require(path.join(core, "stt-words.js"));

test("русские фразы — ru", () => {
  for (const t of [
    "Здравствуйте. Завтра в десять часов совещание по новому проекту.",
    "Отправьте, пожалуйста, заказ через Telegram сегодня вечером.",
    "У нас скидка на доставку по городу, бор и ака тут ни при чём.",
    "Наш сайт devuz studio работает круглосуточно, звоните.",
    "Она сказала, что у неё всё хорошо.",
  ]) assert.strictEqual(detect(t).lang, "ru", t);
});

test("узбекские фразы — uz, латиницей и кириллицей", () => {
  for (const t of [
    "Assalomu alaykum. Ertaga soat o'nda yig'ilish bo'ladi.",
    "Men bugun ishga bormayman, kasalman",
    "Ассалому алайкум, эртага соат ўнда йиғилиш бўлади.",
    "Bizda chegirma bor, narxi qanday ekanini aytib bering",
  ]) assert.strictEqual(detect(t).lang, "uz", t);
});

test("смешанная ташкентская речь — mixed или uz, и тогда — узбекская модель", () => {
  for (const t of [
    "Ну вообще это yaxshi variant, lekin цена высокая",
    "Короче мы завтра поедем, ertaga gaplashamiz",
    "bu narsa очень дорого получается, понимаешь",
  ]) {
    const l = detect(t).lang;
    assert.ok(l === "mixed" || l === "uz", `${t}: ${l}`);
    assert.ok(wantsUz(t));
  }
  assert.ok(!wantsUz("Позвоните мне завтра после обеда."));
});

test("пустое — unknown", () => {
  assert.strictEqual(detect("").lang, "unknown");
  assert.strictEqual(detect("  123 … ").lang, "unknown");
});

const LIST = W.parse([
  "# свои слова клиента", "", "DevUz", "Чиланзар", "Мирзо Улугбек", "Нодира Каримова",
  "Ортодонт", "Акме-Дент", "Юнусабад", "ok", "a".repeat(60), "раз два три четыре пять",
  "<script>", "Чиланзар",
].join("\n"));

test("разбор списка: пустые, комментарии, длинные, странные и повторы — мимо", () => {
  assert.deepStrictEqual(LIST.map((x) => x.text),
    ["DevUz", "Чиланзар", "Мирзо Улугбек", "Нодира Каримова", "Ортодонт", "Акме-Дент", "Юнусабад"]);
  const many = W.parse(Array.from({ length: 500 }, (_, i) => `Слово${i}`).join("\n"));
  assert.strictEqual(many.length, W.MAX_LINES);
});

test("слово с окончанием не трогаем: «на Чиланзаре» не становится «на Чиланзар»", () => {
  const fix = (t) => W.correct(t, LIST);
  assert.strictEqual(fix("клиника на Чиланзаре"), "клиника на Чиланзаре");
  assert.strictEqual(fix("клиника на Чилонзоре"), "клиника на Чилонзоре");
});

test("исправление по порогу", () => {
  const fix = (t) => W.correct(t, LIST);
  assert.strictEqual(fix("офис на Чилонзар"), "офис на Чиланзар");
  assert.strictEqual(fix("Chilanzar filiali"), "Чиланзар filiali");
  assert.strictEqual(fix("в компании девуз"), "в компании DevUz");
  assert.strictEqual(fix("врач Нодира Каримава примет"), "врач Нодира Каримова примет");
  assert.strictEqual(fix("на Мирза Улугбек"), "на Мирзо Улугбек");
  assert.strictEqual(fix("Yunusobod tumani"), "Юнусабад tumani");
  assert.strictEqual(fix("нужен артодонт"), "нужен Ортодонт");
});

test("обычная речь не портится", () => {
  const fix = (t) => W.correct(t, LIST);
  for (const t of [
    "Здравствуйте, завтра в десять часов совещание по новому проекту.",
    "Мы работаем каждый день, доставка по городу бесплатная.",
    "Bugun ertaga kecha, narxi qancha bo'ladi?",
    "Девушка сказала, что дверь открыта.",
    "Мирный договор подписан.",
    "Чай или кофе?",
    "Ортопед примет вас в пятницу.",
  ]) assert.strictEqual(fix(t), t, t);
});

test("подсказка whisper: целые слова, не длиннее PROMPT_MAX", () => {
  assert.strictEqual(W.prompt(LIST), "DevUz, Чиланзар, Мирзо Улугбек, Нодира Каримова, Ортодонт, Акме-Дент, Юнусабад");
  const long = W.parse(Array.from({ length: 100 }, (_, i) => `Название${i}`).join("\n"));
  const p = W.prompt(long);
  assert.ok(p.length <= W.PROMPT_MAX && p.endsWith(`Название${p.split(", ").length - 1}`));
  assert.strictEqual(W.prompt([]), "");
});

test("файл: нет файла — пусто; поменялся — перечитан", () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "stt-words-"));
  const f = path.join(d, "words.txt");
  assert.deepStrictEqual(W.load(f), []);
  fs.writeFileSync(f, "DevUz\n");
  assert.deepStrictEqual(W.load(f).map((x) => x.text), ["DevUz"]);
  fs.writeFileSync(f, "DevUz\nЧиланзар\n");
  fs.utimesSync(f, new Date(), new Date(Date.now() + 5000));
  assert.deepStrictEqual(W.load(f).map((x) => x.text), ["DevUz", "Чиланзар"]);
  fs.rmSync(d, { recursive: true });
});
