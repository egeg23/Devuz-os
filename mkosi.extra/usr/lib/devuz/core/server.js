// SPDX-License-Identifier: LGPL-2.1-or-later
// «Ядро» DevUz — шлюз моделей и первый кусок API платформы (v1).
// Node без пакетов. Слушает 127.0.0.1:8090 и сокет /run/devuz/core/core.sock
// (сокет — для приложений в песочнице без сети, недели 6–7).
//
// API v1 (совместим с OpenAI):
//   GET  /v1/health            — живо ли «Ядро» и длина очередей (без токена);
//   GET  /v1/models[/<id>]     — задачи, доступные этому токену;
//   POST /v1/chat/completions  — model = задача («chat», «chat-uz», «code»…),
//                                 «Ядро» само выбирает модель по таблице коробки;
//   POST /v1/audio/transcriptions?model=stt&language=ru|uz|auto
//                               — речь в текст: тело — сам файл (OGG/Opus, WAV,
//                                 MP3, FLAC) до 50 МБ; ответ { text, language,
//                                 duration, segments: [{ start, end, text }] }.
//                                 Движок за сокетом — whisper.cpp или GigaAM
//                                 (по формату модели, models-verify): у обоих
//                                 тот же HTTP (/inference, verbose_json), «Ядру»
//                                 разница не видна; GigaAM при auto язык не
//                                 называет — language: null.
//                                 Ещё: model — какая модель отвечала;
//                                 detected — язык фразы по тексту (только
//                                 режим «две модели» при auto, договор v4).
//   POST /v1/audio/stream?model=stt-live&language=ru|uz|auto&rate=8000|16000&pause=0.5
//                               — живой поток (суфлёр звонка, договор v6):
//                                 тело — PCM s16le моно кусками (chunked), ответ —
//                                 NDJSON по мере речи: ready, partial (фраза идёт),
//                                 final (фраза кончилась: start, end, text,
//                                 language, model, detected), end. Задача должна
//                                 быть потоковой (stream: true в таблице).
// Токен приложения — Authorization: Bearer <токен>. На коробке хранится
// только sha256 токена: /etc/devuz/core/apps.d/<приложение>.json
//   {"token_sha256": "...", "tasks": ["chat"], "priority": "staff"}
// Приоритеты очереди: live > chat > staff > night. Приложение может только
// понизить свой приоритет (заголовок X-DevUz-Priority), но не повысить.
// Старение (age_s бэкенда, по умолчанию 60 с): кто ждёт дольше, поднимается
// на ступень за каждые age_s, но не выше chat — ночные задачи днём не
// голодают, а live всё равно идёт первым (core/queue.js).
// Очередь на бэкенд ограничена (max_queue): лишний запрос сразу получает 429
// с Retry-After, а не ждёт бесконечно — коробка не «тормозит у всех».
// Учёт: /var/lib/devuz/core/usage-ГГГГ-ММ-ДД.jsonl — кто, задача, токены,
// время. Текст запросов и ответов не пишется никуда.
// Таблица задач: /etc/devuz/core/tasks.json, иначе tasks.<класс коробки>.json
// (/run/devuz/box/box.json, devuz-box-class), иначе tasks.json. Задачи нет
// на этой модели коробки — 404 с подсказкой, на какой она есть.
// Облако выключено: задачи ведут только на адреса из таблицы коробки.
"use strict";
const http = require("node:http");
const https = require("node:https");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const anthropic = require(path.join(__dirname, "anthropic.js"));
const pq = require(path.join(__dirname, "queue.js"));
const sttLang = require(path.join(__dirname, "stt-lang.js"));
const sttWords = require(path.join(__dirname, "stt-words.js"));
const sttStream = require(path.join(__dirname, "stt-stream.js"));

// DEVUZ_CORE_ROOT и DEVUZ_CORE_PORT — только для проверки на раннере
// (tests/core-stt.test.js): все пути под временной папкой, свой порт. Служба
// коробки их не задаёт.
const ROOT = process.env.DEVUZ_CORE_ROOT || "";
const PORT = Number(process.env.DEVUZ_CORE_PORT) || 8090;
const TASKS_ETC = ROOT + "/etc/devuz/core/tasks.json";
const TASKS_USR_DIR = ROOT + "/usr/share/devuz/core";
const BOX_JSON = ROOT + "/run/devuz/box/box.json";
const APPS_DIR = ROOT + "/etc/devuz/core/apps.d";
const USAGE_DIR = ROOT + "/var/lib/devuz/core";
const SOCK = ROOT + "/run/devuz/core/core.sock";
const WORDS_FILE = ROOT + "/var/lib/devuz/stt-words/words.txt";
const PRIORITIES = ["live", "chat", "staff", "night"];
const BODY_LIMIT = 2 << 20; // 2 МБ: текстовым задачам больше не нужно
const AUDIO_LIMIT = 50 << 20; // запись совещания на час в Opus — ~30 МБ
const LANGS = new Set(["ru", "uz", "en", "auto"]);
const USAGE_BUF_LIMIT = 1 << 20; // буферизуем обычный ответ для учёта не больше 1 МБ

function log(...a) { console.log("DEVUZ-CORE", ...a); }

// --- настройки: битый файл не подменяется молча другим
function checkTasks(t) {
  if (!t || typeof t !== "object" || !t.backends || typeof t.backends !== "object" || !t.tasks || typeof t.tasks !== "object")
    throw new Error("нужны объекты backends и tasks");
  const backends = new Map();
  for (const [name, b] of Object.entries(t.backends)) {
    if (!b || typeof b.url !== "string") throw new Error(`у бэкенда «${name}» нет url`);
    const u = new URL(b.url); // бросит на кривом адресе
    if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error(`бэкенд «${name}»: только http или https`);
    // Сокет вместо адреса — для серверов без ключа (речь): к ним ходит только «Ядро».
    if (b.socket !== undefined && (typeof b.socket !== "string" || !/^\/run\/devuz\/[A-Za-z0-9._/-]+\.sock$/.test(b.socket) || b.socket.includes(".."))) throw new Error(`бэкенд «${name}»: socket — путь /run/devuz/….sock`);
    const int = (v, d, min) => (v === undefined ? d : Number.isInteger(v) && v >= min ? v : NaN);
    const be = { url: b.url.replace(/\/+$/, ""), socket: b.socket || null, concurrency: int(b.concurrency, 1, 1), maxQueue: int(b.max_queue, 32, 0), timeoutMs: int(b.timeout_s, 120, 1) * 1000, maxWaitMs: int(b.max_wait_s, 300, 1) * 1000, ageMs: int(b.age_s, 60, 0) * 1000, streams: int(b.streams, 2, 0), keyFile: typeof b.key_file === "string" ? b.key_file : null };
    if ([be.concurrency, be.maxQueue, be.timeoutMs, be.maxWaitMs, be.ageMs, be.streams].some(Number.isNaN)) throw new Error(`бэкенд «${name}»: concurrency, max_queue, timeout_s, max_wait_s, age_s, streams — целые числа`);
    backends.set(name, be);
  }
  const tasks = new Map();
  for (const [name, r] of Object.entries(t.tasks)) {
    if (!r || !backends.has(r.backend) || typeof r.model !== "string") throw new Error(`задача «${name}»: нет такого бэкенда или model`);
    const route = { backend: r.backend, model: r.model };
    // Живой поток речи (договор v6): задача отдаёт поток, а не запись.
    if (r.stream !== undefined) {
      if (typeof r.stream !== "boolean") throw new Error(`задача «${name}»: stream — true или false`);
      route.stream = r.stream;
    }
    // Вторая модель речи — узбекская (режим «две модели», договор v4).
    if (r.uz !== undefined) {
      if (!r.uz || !backends.has(r.uz.backend) || typeof r.uz.model !== "string" || r.uz.backend === r.backend)
        throw new Error(`задача «${name}»: uz — { backend, model } другого бэкенда`);
      route.uz = { backend: r.uz.backend, model: r.uz.model };
    }
    tasks.set(name, route);
  }
  const unavailable = new Map();
  for (const [name, why] of Object.entries(t.unavailable || {})) if (typeof why === "string") unavailable.set(name, why);
  return { backends, tasks, unavailable };
}

// Класс коробки (devuz-box-class: lite / pro / jarvis…). Своя таблица задач
// на класс — tasks.<класс>.json; нет такой — общая tasks.json.
function boxClass() {
  try {
    const c = JSON.parse(fs.readFileSync(BOX_JSON, "utf8")).class;
    return typeof c === "string" && /^[a-z-]{2,20}$/.test(c) ? c : null;
  } catch { return null; }
}

function loadTasks(prev) {
  // /etc (таблица этой коробки) главнее /usr (заводская). Если в /etc файл
  // есть, но битый — заводскую НЕ берём: оставляем прежнюю таблицу, а при
  // старте работаем без задач и громко пишем в журнал.
  const cls = boxClass();
  const byClass = cls && path.join(TASKS_USR_DIR, `tasks.${cls}.json`);
  const f = fs.existsSync(TASKS_ETC) ? TASKS_ETC : byClass && fs.existsSync(byClass) ? byClass : path.join(TASKS_USR_DIR, "tasks.json");
  try {
    const t = checkTasks(JSON.parse(fs.readFileSync(f, "utf8")));
    t.file = f; t.boxClass = cls || "неизвестен";
    log("таблица задач", f, "класс коробки", t.boxClass);
    return t;
  } catch (e) {
    log("ОШИБКА в", f, "—", e.message, prev ? "(оставляю прежнюю таблицу)" : "(задач нет, пока файл не исправят)");
    return prev || { backends: new Map(), tasks: new Map(), unavailable: new Map(), file: f, boxClass: cls || "неизвестен" };
  }
}

function loadApps(prev) {
  const apps = new Map();
  const prevById = new Map([...(prev || new Map()).entries()].map(([h, a]) => [a.id, [h, a]]));
  let names = [];
  try { names = fs.readdirSync(APPS_DIR).filter((n) => n.endsWith(".json")); } catch { return apps; }
  const owner = new Map(); // отпечаток токена -> файл
  const dups = new Set();
  for (const n of names.sort()) {
    const id = n.slice(0, -5);
    try {
      const a = JSON.parse(fs.readFileSync(path.join(APPS_DIR, n), "utf8"));
      if (!a || typeof a.token_sha256 !== "string" || !/^[0-9a-f]{64}$/i.test(a.token_sha256) || !Array.isArray(a.tasks))
        throw new Error("нет token_sha256 или tasks");
      const prio = PRIORITIES.includes(a.priority) ? a.priority : "night";
      const h = a.token_sha256.toLowerCase();
      // Один токен в двух файлах — непонятно, чьи права: не пускаем ни одного.
      if (owner.has(h)) { log("ОШИБКА: один токен в", owner.get(h), "и", n, "— оба отключены"); dups.add(h); continue; }
      owner.set(h, n);
      apps.set(h, { id, tasks: new Set(a.tasks.filter((t) => typeof t === "string")), priority: prio });
    } catch (e) {
      // Битый файл при перечитывании не отнимает у приложения доступ.
      const old = prevById.get(id);
      log("ОШИБКА в приложении", n, "—", e.message, old ? "(оставляю прежнее)" : "(пропускаю)");
      if (old) apps.set(old[0], old[1]);
    }
  }
  for (const h of dups) apps.delete(h);
  return apps;
}

let TASKS = loadTasks(null);
let APPS = loadApps(null);
process.on("SIGHUP", () => { TASKS = loadTasks(TASKS); APPS = loadApps(APPS); log("настройки перечитаны"); });

// --- очередь: по одной на каждый бэкенд, с ограничением одновременных вызовов
const queues = new Map(); // backend -> {running, waiting: []}
function queue(name) {
  let q = queues.get(name);
  if (!q) { q = { running: 0, waiting: [] }; queues.set(name, q); }
  return q;
}
function pump(name) {
  const q = queue(name);
  const be = TASKS.backends.get(name);
  const limit = be ? be.concurrency : 1;
  const ageMs = be ? be.ageMs : 0;
  while (q.running < limit && q.waiting.length) {
    // Порядок считаем в момент выбора: ступень зависит от того, сколько ждали.
    const [w] = q.waiting.splice(pq.pick(q.waiting, Date.now(), ageMs), 1);
    q.running++; clearTimeout(w.timer); w.resolve(true);
  }
}
// Встать в очередь. null — очередь полна (ответить 429). w.ready даёт true —
// очередь дошла, false — ждали дольше max_wait_s (ответить 503, а не висеть:
// модель может быть занята одним длинным ответом сколько угодно).
function enqueue(name, prio) {
  const q = queue(name);
  const be = TASKS.backends.get(name);
  if (q.waiting.length >= be.maxQueue && q.running >= be.concurrency) return null;
  const w = { rank: PRIORITIES.indexOf(prio), seq: process.hrtime.bigint(), since: Date.now() };
  w.ready = new Promise((resolve) => { w.resolve = resolve; });
  w.timer = setTimeout(() => { cancel(name, w); w.resolve(false); }, be.maxWaitMs);
  q.waiting.push(w);
  pump(name);
  return w;
}
function cancel(name, w) { clearTimeout(w.timer); const q = queue(name); const i = q.waiting.indexOf(w); if (i >= 0) q.waiting.splice(i, 1); }
function release(name) { const q = queue(name); if (q.running > 0) q.running--; pump(name); }

// --- ответы в формате OpenAI
function send(res, code, obj, extra) {
  if (res.headersSent || res.destroyed) return;
  const body = JSON.stringify(obj);
  res.writeHead(code, { "content-type": "application/json; charset=utf-8", "content-length": Buffer.byteLength(body), ...extra });
  res.end(body);
}
function fail(res, code, type, message, extra) { send(res, code, { error: { type, message, code: type } }, extra); }
const failOpenAi = fail;
// То же — в формате Anthropic (вход /v1/messages).
function failA(res, code, type, message, extra) { send(res, code, anthropic.errorBody(code, type, message), extra); }

function auth(req) {
  // SDK Anthropic шлёт токен в x-api-key, OpenAI — в Authorization: Bearer.
  const m = /^Bearer\s+(\S+)$/.exec(req.headers.authorization || "");
  const k = m ? m[1] : typeof req.headers["x-api-key"] === "string" ? req.headers["x-api-key"].trim() : "";
  if (!k) return null;
  return APPS.get(crypto.createHash("sha256").update(k).digest("hex")) || null;
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const parts = []; let size = 0; let over = false;
    req.on("data", (c) => { if (over) return; size += c.length; if (size > limit) { over = true; reject(Object.assign(new Error("слишком большой запрос"), { tooLarge: true })); } else parts.push(c); });
    req.on("end", () => { if (!over) resolve(Buffer.concat(parts)); });
    req.on("error", reject);
  });
}

// --- учёт: файл на каждый день, каталог создан при старте
try { fs.mkdirSync(USAGE_DIR, { recursive: true }); } catch (e) { log("ОШИБКА каталог учёта:", e.message); }
function usage(rec) {
  const f = path.join(USAGE_DIR, `usage-${rec.ts.slice(0, 10)}.jsonl`);
  fs.appendFile(f, JSON.stringify(rec) + "\n", (e) => { if (e) log("ОШИБКА учёт:", e.message); });
}

// Токены из потока SSE: берём последний кусок с "usage" (его шлёт бэкенд при
// stream_options.include_usage), держим в памяти только хвост, не весь ответ.
function sseUsage() {
  let tail = ""; let u = null;
  return {
    feed(c) {
      tail += c.toString("utf8");
      const lines = tail.split("\n"); tail = lines.pop().slice(-65536);
      for (const l of lines) if (l.startsWith("data:") && l.includes('"usage"')) { try { u = JSON.parse(l.slice(5)).usage || u; } catch {} }
    },
    get() { return u || {}; },
  };
}

async function chat(req, res, app, fmt) {
  const isA = fmt === "anthropic";
  const fail = isA ? failA : failOpenAi; // ошибки — в формате того входа, куда пришли
  let raw;
  try { raw = await readBody(req, BODY_LIMIT); } catch (e) {
    if (e.tooLarge) { fail(res, 413, "invalid_request_error", `запрос больше ${BODY_LIMIT >> 20} МБ`, { connection: "close" }); req.resume(); return; }
    throw e;
  }
  let body;
  try { body = JSON.parse(raw.toString("utf8")); } catch (e) { return fail(res, 400, "invalid_request_error", "тело запроса — не JSON: " + e.message); }
  raw = null;
  if (!body || typeof body !== "object" || Array.isArray(body)) return fail(res, 400, "invalid_request_error", "тело запроса — не объект JSON");
  // Anthropic: клиент мог просить поток — ответим потоком событий из готового ответа.
  const wantStream = isA && body.stream === true;
  if (isA) body = anthropic.toOpenAiRequest(body);
  const task = body.model;
  if (typeof task !== "string" || !TASKS.tasks.has(task)) {
    // Задача есть на других моделях коробки — сказать, где (магазин покажет).
    const where = typeof task === "string" && TASKS.unavailable.has(task) ? `: ${TASKS.unavailable.get(task)}` : "";
    return fail(res, 404, "not_found_error", `задачи «${String(task)}» на этой коробке нет${where}`);
  }
  if (!app.tasks.has(task)) return fail(res, 403, "permission_error", `приложению «${app.id}» задача «${task}» не разрешена`);
  const route = TASKS.tasks.get(task);
  const be = TASKS.backends.get(route.backend);
  const bname = route.backend;

  // Приоритет: не выше, чем у приложения.
  let prio = app.priority;
  const asked = String(req.headers["x-devuz-priority"] || "");
  if (PRIORITIES.includes(asked) && PRIORITIES.indexOf(asked) > PRIORITIES.indexOf(prio)) prio = asked;

  const t0 = Date.now();
  const w = enqueue(bname, prio);
  if (!w) {
    usage({ ts: new Date().toISOString(), app: app.id, task, model: route.model, prio, wait_ms: 0, ms: 0, status: 429 });
    return fail(res, 429, "rate_limit_error", "коробка занята, повторите позже", { "retry-after": "5" });
  }
  // Клиент ушёл, пока ждал в очереди, — убираем его, модель зря не гоняем.
  let gone = false;
  const onGone = () => { gone = true; cancel(bname, w); };
  res.on("close", onGone);
  const ok = await w.ready;
  res.off("close", onGone);
  if (!ok) {
    usage({ ts: new Date().toISOString(), app: app.id, task, model: route.model, prio, wait_ms: Date.now() - t0, ms: Date.now() - t0, status: 503 });
    if (!gone && !res.destroyed) fail(res, 503, "overloaded_error", `очередь не дошла за ${be.maxWaitMs / 1000} с, повторите позже`, { "retry-after": "10" });
    return;
  }
  if (gone || res.destroyed) { release(bname); return; }

  const waited = Date.now() - t0;
  let done = false;
  const finish = (rec) => { if (done) return; done = true; release(bname); usage({ ts: new Date().toISOString(), app: app.id, task, model: route.model, prio, wait_ms: waited, ms: Date.now() - t0, ...rec }); };

  try {
    const stream = body.stream === true;
    const fwd = { ...body, model: route.model };
    if (stream) fwd.stream_options = { ...(body.stream_options || {}), include_usage: true };
    const out = Buffer.from(JSON.stringify(fwd));
    body = null;
    const url = new URL(be.url + "/chat/completions");
    const mod = url.protocol === "https:" ? https : http;
    const hdr = { "content-type": "application/json", "content-length": out.length };
    // Ключ бэкенда (сервер модели пускает только «Ядро») — читаем при каждом
    // запросе: он новый на каждую загрузку коробки.
    if (be.keyFile) { try { hdr.authorization = "Bearer " + fs.readFileSync(be.keyFile, "utf8").trim(); } catch {} }
    const up = mod.request(url, { method: "POST", headers: hdr }, (r) => {
      if (isA) return relayAnthropic(r);
      res.writeHead(r.statusCode || 502, { "content-type": r.headers["content-type"] || "application/json", "x-devuz-task": task, "x-devuz-priority": prio });
      const sse = stream ? sseUsage() : null;
      const chunks = []; let size = 0;
      r.on("data", (c) => {
        if (sse) sse.feed(c);
        else if ((size += c.length) <= USAGE_BUF_LIMIT) chunks.push(c);
        if (!res.write(c)) { r.pause(); res.once("drain", () => r.resume()); }
      });
      r.on("end", () => {
        if (!r.complete) return; // обрыв — разберётся "close"
        res.end();
        let u = {};
        if (sse) u = sse.get();
        else if (size <= USAGE_BUF_LIMIT) { try { u = JSON.parse(Buffer.concat(chunks).toString("utf8")).usage || {}; } catch {} }
        finish({ status: r.statusCode, prompt_tokens: u.prompt_tokens ?? null, completion_tokens: u.completion_tokens ?? null });
      });
      r.on("close", () => {
        if (r.complete) return;
        // Бэкенд оборвал ответ посреди — клиенту честный обрыв, а не вечное ожидание.
        finish({ status: 502 });
        res.destroy();
      });
    });
    // Вход Anthropic: ответ бэкенда целиком (не больше 8 МБ) → сообщение Anthropic.
    const relayAnthropic = (r) => {
      const parts = []; let size = 0;
      r.on("data", (c) => { size += c.length; if (size <= 8 << 20) parts.push(c); });
      r.on("end", () => {
        if (!r.complete) return;
        let j = null;
        try { j = JSON.parse(Buffer.concat(parts).toString("utf8")); } catch {}
        if (r.statusCode !== 200 || !j || size > 8 << 20) {
          finish({ status: r.statusCode === 200 ? 502 : r.statusCode });
          return failA(res, r.statusCode === 200 ? 502 : r.statusCode || 502, "api_error", "модель ответила ошибкой: " + String(j && j.error && j.error.message || r.statusCode).slice(0, 300));
        }
        const msg = anthropic.fromOpenAiResponse(j, task);
        finish({ status: 200, prompt_tokens: msg.usage.input_tokens, completion_tokens: msg.usage.output_tokens });
        const extra = { "x-devuz-task": task, "x-devuz-priority": prio };
        if (!wantStream) return send(res, 200, msg, extra);
        if (res.destroyed) return;
        res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache", ...extra });
        res.end(anthropic.sseFromMessage(msg));
      });
      r.on("close", () => { if (r.complete) return; finish({ status: 502 }); res.destroy(); });
    };
    // Бэкенд молчит дольше timeout_s (до первого байта или между кусками) — обрыв.
    up.setTimeout(be.timeoutMs, () => up.destroy(Object.assign(new Error(`модель молчит дольше ${be.timeoutMs / 1000} с`), { timeout: true })));
    up.on("error", (e) => {
      const code = e.timeout ? 504 : 503;
      finish({ status: code });
      if (!res.headersSent) fail(res, code, "unavailable", "модель недоступна: " + e.message);
      else res.destroy();
    });
    res.on("close", () => { if (!done) { up.destroy(); finish({ status: 499 }); } });
    up.end(out);
  } catch (e) {
    finish({ status: 500 });
    throw e;
  }
}

// Речь в текст. Тело — файл как есть; бэкенду (whisper-server или сервер
// GigaAM с тем же HTTP — tools/images/stt-gigaam) — multipart.
// Очередь та же, что у чата, но у речи свой бэкенд: длинная запись не держит
// чат, а приоритет приложения работает так же.
//
// Режим «две модели» (Про и Джарвис, договор v4): у задачи в таблице есть
// поле uz — бэкенд узбекской модели (whisper, rubaistt) на своём сокете.
//   language=uz   → сразу узбекская модель;
//   language=ru|en → основная (GigaAM);
//   language=auto → основная, потом язык по тексту кодом (core/stt-lang.js):
//                   узбекская или смешанная фраза — повтор на узбекской.
// Узбекской модели нет (сокета нет, служба не поднялась) — всё идёт на
// основную, как в режиме одной модели. В ответе — какая модель отвечала
// (model) и, если язык решал код, что он решил (detected).
// Свои слова клиента (core/stt-words.js): подсказка whisper-серверу и
// исправление текста любого движка.
async function transcribe(req, res, app, url) {
  const task = url.searchParams.get("model") || "stt";
  if (!TASKS.tasks.has(task)) {
    const where = TASKS.unavailable.has(task) ? `: ${TASKS.unavailable.get(task)}` : "";
    req.resume();
    return fail(res, 404, "not_found_error", `задачи «${task}» на этой коробке нет${where}`);
  }
  if (!app.tasks.has(task)) { req.resume(); return fail(res, 403, "permission_error", `приложению «${app.id}» задача «${task}» не разрешена`); }
  const lang = url.searchParams.get("language") || "auto";
  if (!LANGS.has(lang)) { req.resume(); return fail(res, 400, "invalid_request_error", "language — ru, uz, en или auto"); }
  let audio;
  try { audio = await readBody(req, AUDIO_LIMIT); } catch (e) {
    if (e.tooLarge) { fail(res, 413, "invalid_request_error", `запись больше ${AUDIO_LIMIT >> 20} МБ`, { connection: "close" }); req.resume(); return; }
    throw e;
  }
  if (!audio.length) return fail(res, 400, "invalid_request_error", "пустое тело: нужен сам файл записи");
  const route = TASKS.tasks.get(task);
  let prio = app.priority;
  const asked = String(req.headers["x-devuz-priority"] || "");
  if (PRIORITIES.includes(asked) && PRIORITIES.indexOf(asked) > PRIORITIES.indexOf(prio)) prio = asked;
  const words = sttWords.load(WORDS_FILE);
  const hint = sttWords.prompt(words);
  const ctx = { app, task, prio, audio, hint, res };
  // Узбекская модель готова: в таблице есть и её сокет на месте.
  const uzBe = route.uz && TASKS.backends.get(route.uz.backend);
  const uzReady = !!(uzBe && (!uzBe.socket || fs.existsSync(uzBe.socket)));

  let r, detected;
  if (lang === "uz" && uzReady) {
    r = await askStt(ctx, route.uz, "uz");
    // Узбекская модель недоступна — основная тоже знает узбекский.
    if (r.status === 503 && !r.gone) r = await askStt(ctx, route, "uz");
  } else {
    r = await askStt(ctx, route, lang);
    if (r.ok && lang === "auto" && uzReady) {
      detected = sttLang.detect(r.out.text).lang;
      if (detected === "uz" || detected === "mixed") {
        const r2 = await askStt(ctx, route.uz, "uz");
        if (r2.ok) r = r2; // не вышло — остаётся ответ основной модели
        else if (r2.gone) r = r2;
      }
    }
  }
  ctx.audio = null; audio = null;
  if (r.gone || res.destroyed) return;
  if (!r.ok) return fail(res, r.status, r.type, r.message, r.extra);
  const out = r.out;
  if (words.length) {
    out.text = sttWords.correct(out.text, words);
    for (const sg of out.segments) sg.text = sttWords.correct(sg.text, words);
  }
  out.model = r.model;
  if (detected !== undefined) out.detected = detected;
  send(res, 200, out, { "x-devuz-task": task, "x-devuz-priority": prio, "x-devuz-model": r.model });
}

// Один вызов сервера речи: очередь бэкенда, запрос, учёт. Не пишет клиенту —
// возвращает { ok, out, model } или { ok: false, status, type, message }.
async function askStt(ctx, route, lang) {
  const { app, task, prio, audio, hint, res } = ctx;
  const bname = route.backend, be = TASKS.backends.get(bname), model = route.model;
  const t0 = Date.now();
  const rec = (x) => usage({ ts: new Date().toISOString(), app: app.id, task, model, prio, audio_bytes: audio.length, ...x });
  const bad = (status, type, message, extra) => ({ ok: false, status, type, message, extra, model });
  if (res.destroyed) return { ok: false, gone: true };
  const w = enqueue(bname, prio);
  if (!w) { rec({ wait_ms: 0, ms: 0, status: 429 }); return bad(429, "rate_limit_error", "коробка занята, повторите позже", { "retry-after": "10" }); }
  let gone = false;
  const onGone = () => { gone = true; cancel(bname, w); };
  res.on("close", onGone);
  const ok = await w.ready;
  res.off("close", onGone);
  if (!ok) { rec({ wait_ms: Date.now() - t0, ms: Date.now() - t0, status: 503 }); return gone ? { ok: false, gone: true } : bad(503, "overloaded_error", `очередь не дошла за ${be.maxWaitMs / 1000} с`, { "retry-after": "30" }); }
  if (gone || res.destroyed) { release(bname); return { ok: false, gone: true }; }
  const waited = Date.now() - t0;
  return new Promise((resolve) => {
    let done = false;
    const finish = (x, result) => { if (done) return; done = true; release(bname); rec({ wait_ms: waited, ms: Date.now() - t0, ...x }); resolve(result); };
    const boundary = "devuz" + crypto.randomBytes(12).toString("hex");
    const field = (k, v) => `--${boundary}\r\ncontent-disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`;
    // Подсказку (свои слова) берёт whisper-server; GigaAM поле пропускает.
    // carry_initial_prompt — подсказка у каждого 30-секундного окна.
    const extra = hint ? field("prompt", hint) + field("carry_initial_prompt", "true") : "";
    const body = Buffer.concat([
      Buffer.from(field("response_format", "verbose_json") + field("temperature", "0.0") + field("language", lang) + extra +
        `--${boundary}\r\ncontent-disposition: form-data; name="file"; filename="audio"\r\ncontent-type: application/octet-stream\r\n\r\n`, "utf8"),
      audio, Buffer.from(`\r\n--${boundary}--\r\n`)]);
    const target = new URL(be.url + "/inference");
    const opts = { method: "POST", headers: { "content-type": `multipart/form-data; boundary=${boundary}`, "content-length": body.length } };
    if (be.socket) Object.assign(opts, { socketPath: be.socket, path: target.pathname });
    if (be.keyFile) { try { opts.headers.authorization = "Bearer " + fs.readFileSync(be.keyFile, "utf8").trim(); } catch {} }
    const mod = !be.socket && target.protocol === "https:" ? https : http;
    const onResp = (r) => {
      const parts = []; let size = 0;
      r.on("data", (c) => { size += c.length; if (size <= 8 << 20) parts.push(c); });
      r.on("end", () => {
        let j = null;
        try { j = JSON.parse(Buffer.concat(parts).toString("utf8")); } catch {}
        if (r.statusCode !== 200 || !j || j.error || size > 8 << 20) {
          const code = r.statusCode === 200 ? 502 : r.statusCode || 502;
          return finish({ status: code }, bad(code, "api_error", "распознавание не удалось: " + String(j && j.error || r.statusCode).slice(0, 300)));
        }
        const segments = (Array.isArray(j.segments) ? j.segments : []).map((x) => ({ start: Number(x.start) || 0, end: Number(x.end) || 0, text: String(x.text || "").trim() }));
        const out = { text: String(j.text || "").trim(), language: typeof j.language === "string" ? j.language : null, duration: Number(j.duration) || null, segments };
        finish({ status: 200, audio_s: out.duration }, { ok: true, out, model });
      });
      r.on("close", () => { if (r.complete) return; finish({ status: 502 }, bad(502, "api_error", "распознавание оборвалось")); });
    };
    const up = be.socket ? http.request(opts, onResp) : mod.request(target, opts, onResp);
    up.setTimeout(be.timeoutMs, () => up.destroy(Object.assign(new Error(`распознавание молчит дольше ${be.timeoutMs / 1000} с`), { timeout: true })));
    up.on("error", (e) => { const code = e.timeout ? 504 : 503; finish({ status: code }, bad(code, "unavailable", "распознавание недоступно: " + e.message)); });
    const onClose = () => { if (!done) { up.destroy(); finish({ status: 499 }, { ok: false, gone: true }); } };
    res.once("close", onClose);
    up.end(body);
  });
}

// Живой поток речи (договор v6). Тело — PCM s16le моно (8 или 16 кГц)
// кусками; ответ — NDJSON по мере речи. Очередь бэкенда поток не занимает
// (он идёт весь звонок): у бэкенда свой предел потоков (streams), а службе
// речи уходит приоритет — live у неё идёт мимо ночных записей.
//  * служба умеет поток (GigaAM, /stream) — её события идут клиенту;
//    окончательная фраза при auto и режиме «две модели» — язык по тексту,
//    узбекская или смешанная — повтор на узбекской модели: звук фразы
//    «Ядро» вырезает из своих последних 60 с потока;
//  * не умеет (whisper.cpp, 404) — «Ядро» режет поток на фразы по паузам
//    само (stt-stream.js) и шлёт каждую фразу как запись (/inference): только
//    окончательный текст, без промежуточного.
// Свои слова клиента правят и промежуточный, и окончательный текст.
// Учёт — одна строка на поток: длительность, фраз, время; текста нет.
const streamsActive = new Map(); // бэкенд → потоков сейчас
async function stream(req, res, app, url) {
  const task = url.searchParams.get("model") || "stt-live";
  const bad = (code, type, msg) => { req.resume(); return fail(res, code, type, msg); };
  if (!TASKS.tasks.has(task)) {
    const where = TASKS.unavailable.has(task) ? `: ${TASKS.unavailable.get(task)}` : "";
    return bad(404, "not_found_error", `задачи «${task}» на этой коробке нет${where}`);
  }
  if (!app.tasks.has(task)) return bad(403, "permission_error", `приложению «${app.id}» задача «${task}» не разрешена`);
  const route = TASKS.tasks.get(task);
  if (route.stream !== true) return bad(400, "invalid_request_error", `задача «${task}» не потоковая — запись целиком: /v1/audio/transcriptions`);
  const lang = url.searchParams.get("language") || "auto";
  if (!LANGS.has(lang)) return bad(400, "invalid_request_error", "language — ru, uz, en или auto");
  const rate = Number(url.searchParams.get("rate") || 16000);
  const pause = Number(url.searchParams.get("pause") || 0.5);
  if (rate !== 8000 && rate !== 16000) return bad(400, "invalid_request_error", "rate — 8000 или 16000 (PCM s16le моно)");
  if (!(pause >= 0.2 && pause <= 3)) return bad(400, "invalid_request_error", "pause — 0.2–3 с");
  let prio = app.priority;
  const asked = String(req.headers["x-devuz-priority"] || "");
  if (PRIORITIES.includes(asked) && PRIORITIES.indexOf(asked) > PRIORITIES.indexOf(prio)) prio = asked;
  const bname = route.backend, be = TASKS.backends.get(bname);
  const active = streamsActive.get(bname) || 0;
  if (active >= be.streams) {
    usage({ ts: new Date().toISOString(), app: app.id, task, model: route.model, prio, stream: true, ms: 0, status: 429 });
    return bad(429, "rate_limit_error", `живых потоков уже ${active} — больше коробка не берёт`);
  }
  streamsActive.set(bname, active + 1);

  const t0 = Date.now();
  const words = sttWords.load(WORDS_FILE);
  const hint = sttWords.prompt(words);
  const uzBe = route.uz && TASKS.backends.get(route.uz.backend);
  const uzReady = !!(uzBe && (!uzBe.socket || fs.existsSync(uzBe.socket)));
  const ring = new sttStream.Ring(rate, 60);
  let mode = null; // "stream" — служба умеет поток; "segment" — режем сами
  let seg = null, finals = 0, closed = false, ended = false, upDone = false, status = 200;
  let chain = Promise.resolve();
  const later = (fn) => { chain = chain.then(fn).catch((e) => log("ОШИБКА поток:", e.message)); };
  const write = (obj) => { if (!res.destroyed && !res.writableEnded) res.write(JSON.stringify(obj) + "\n"); };
  const fix = (t) => (words.length ? sttWords.correct(t, words) : t);
  res.writeHead(200, { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-cache", "x-devuz-task": task, "x-devuz-priority": prio });
  let done = false;
  const finish = () => {
    if (done) return; done = true;
    streamsActive.set(bname, Math.max(0, (streamsActive.get(bname) || 1) - 1));
    usage({ ts: new Date().toISOString(), app: app.id, task, model: route.model, prio, stream: true, mode, audio_s: Math.round(ring.seconds * 10) / 10, finals, ms: Date.now() - t0, status });
    if (!res.destroyed && !res.writableEnded) res.end();
  };
  const ctxFor = (pcm) => ({ app, task, prio, audio: sttStream.wav(pcm, rate), hint, res });

  // Окончательная фраза: язык по тексту и повтор на узбекской модели.
  const final = async (ev) => {
    const out = { type: "final", id: ev.id, start: ev.start, end: ev.end, text: String(ev.text || ""), language: ev.language ?? null, model: route.model };
    if (lang === "auto" && uzReady) {
      out.detected = sttLang.detect(out.text).lang;
      if (out.detected === "uz" || out.detected === "mixed") {
        const r = await askStt(ctxFor(ring.slice(ev.start, ev.end + 0.2)), route.uz, "uz");
        if (r.ok) { out.text = r.out.text; out.model = r.model; out.language = "uz"; }
      }
    }
    out.text = fix(out.text);
    finals++;
    write(out);
  };
  // Запасной путь: фраза (секунды) → запись → /inference, как transcribe().
  let segId = 0;
  const phrase = async (u) => {
    const pcm = ring.slice(u.start, u.end + 0.2);
    if (!pcm.length) return;
    const ctx = ctxFor(pcm);
    let r = lang === "uz" && uzReady ? await askStt(ctx, route.uz, "uz") : await askStt(ctx, route, lang);
    if (r.gone) return;
    if (!r.ok) { write({ type: "error", error: r.message }); return; }
    const out = { type: "final", id: segId++, start: Math.round(u.start * 100) / 100, end: Math.round(u.end * 100) / 100, text: r.out.text, language: r.out.language, model: r.model };
    if (lang === "auto" && uzReady) {
      out.detected = sttLang.detect(out.text).lang;
      if (out.detected === "uz" || out.detected === "mixed") {
        const r2 = await askStt(ctx, route.uz, "uz");
        if (r2.ok) { out.text = r2.out.text; out.model = r2.model; out.language = "uz"; }
      }
    }
    if (!out.text) return;
    out.text = fix(out.text);
    finals++;
    write(out);
  };
  const toSegment = () => {
    mode = "segment";
    seg = new sttStream.Segmenter(rate, { pause });
    write({ type: "ready", rate, language: lang, partials: false });
    const first = ring.slice(0, ring.seconds); // всё, что пришло, пока ждали службу
    for (const u of seg.feed(first)) later(() => phrase(u));
    if (ended) endSegment();
  };
  const endSegment = () => {
    for (const u of seg.flush()) later(() => phrase(u));
    later(() => { write({ type: "end", duration: Math.round(ring.seconds * 1000) / 1000, finals }); finish(); });
  };

  // Умеет ли служба поток: /health службы GigaAM называет детектор речи
  // (поле vad), whisper-server — нет. Пока спрашиваем, звук копится в ring.
  const q = new URLSearchParams({ language: lang, rate: String(rate), pause: String(pause) });
  let up = null;
  const openStream = () => {
    mode = "stream";
    const headers = { "transfer-encoding": "chunked", "content-type": "application/octet-stream", "x-devuz-priority": prio };
    if (be.keyFile) { try { headers.authorization = "Bearer " + fs.readFileSync(be.keyFile, "utf8").trim(); } catch {} }
    const target = new URL(be.url + "/stream?" + q);
    up = be.socket ? http.request({ method: "POST", path: target.pathname + target.search, headers, socketPath: be.socket })
      : (target.protocol === "https:" ? https : http).request(target, { method: "POST", headers });
    up.on("response", (r) => {
      if (r.statusCode !== 200) {
        r.resume(); status = r.statusCode || 502;
        later(() => { write({ type: "error", error: `служба речи ответила ${r.statusCode}` }); finish(); });
        return;
      }
      const parse = sttStream.lines();
      r.on("data", (c) => {
        for (const ev of parse(c)) {
          if (ev.type === "partial") later(() => write({ type: "partial", id: ev.id, start: ev.start, text: fix(String(ev.text || "")) }));
          else if (ev.type === "final") later(() => final(ev));
          else if (ev.type === "ready") later(() => write({ type: "ready", rate, language: lang, partials: ev.partials !== false }));
          else if (ev.type === "error") later(() => write({ type: "error", error: String(ev.error || "").slice(0, 300) }));
        }
      });
      r.on("end", () => { upDone = true; later(() => { write({ type: "end", duration: Math.round(ring.seconds * 1000) / 1000, finals }); finish(); }); });
      r.on("close", () => { if (!upDone && !done) { status = 502; later(() => { write({ type: "error", error: "служба речи оборвала поток" }); finish(); }); } });
    });
    up.on("error", (e) => { if (!done) { status = 503; later(() => { write({ type: "error", error: "служба речи недоступна: " + e.message }); finish(); }); } });
    up.setTimeout(be.timeoutMs, () => up.destroy(new Error("служба речи молчит")));
    const first = ring.slice(0, ring.seconds + 1);
    if (first.length) up.write(first);
    if (ended) up.end();
  };
  const probe = () => {
    const opts = { method: "GET", path: "/health", timeout: 5000 };
    const onR = (r) => {
      const parts = []; r.on("data", (c) => parts.push(c));
      r.on("end", () => {
        let j = null; try { j = JSON.parse(Buffer.concat(parts).toString("utf8")); } catch {}
        if (closed) return;
        if (r.statusCode === 200 && j && typeof j.vad === "string") openStream(); else toSegment();
      });
    };
    const h = be.socket ? http.request({ ...opts, socketPath: be.socket }, onR) : (new URL(be.url).protocol === "https:" ? https : http).request(be.url + "/health", opts, onR);
    h.on("timeout", () => h.destroy(new Error("молчит")));
    h.on("error", (e) => { if (!done) { status = 503; write({ type: "error", error: "служба речи недоступна: " + e.message }); finish(); } });
    h.end();
  };
  probe();

  req.on("data", (c) => {
    ring.push(c);
    if (mode === "segment") { for (const u of seg.feed(c)) later(() => phrase(u)); }
    else if (mode === "stream" && up && !up.destroyed) { if (!up.write(c)) { req.pause(); up.once("drain", () => req.resume()); } }
  });
  req.on("end", () => { ended = true; if (mode === "segment") endSegment(); else if (mode === "stream" && up && !up.destroyed) up.end(); });
  // Клиент ушёл (отбой без конца тела) — гасим поток службы.
  res.setMaxListeners(0); // askStt подписывается на close на каждую фразу
  res.on("close", () => { closed = true; if (!done) { status = 499; if (up) up.destroy(); finish(); } });
  req.setTimeout(120000, () => { status = 408; if (up) up.destroy(); req.destroy(); });
}

function health(res) {
  const q = {};
  const now = Date.now();
  for (const [name, x] of queues) q[name] = { running: x.running, waiting: x.waiting.length, oldest_wait_s: x.waiting.length ? Math.round((now - Math.min(...x.waiting.map((w) => w.since))) / 1000) : 0 };
  for (const [name, n] of streamsActive) if (n) (q[name] = q[name] || { running: 0, waiting: 0, oldest_wait_s: 0 }).streams = n;
  send(res, 200, { status: "ok", api: "v1", box_class: TASKS.boxClass, tasks: TASKS.tasks.size, queues: q });
}

async function handle(req, res) {
  const url = new URL(req.url, "http://core");
  if (req.method === "GET" && url.pathname === "/v1/health") return health(res);
  const app = auth(req);
  if (!app) return (url.pathname === "/v1/messages" ? failA : fail)(res, 401, "authentication_error", "нужен токен приложения (Authorization: Bearer … или x-api-key)", { "www-authenticate": "Bearer" });
  const mine = () => [...app.tasks].filter((t) => TASKS.tasks.has(t));
  const model = (t) => ({ id: t, object: "model", owned_by: "devuz" });
  if (req.method === "GET" && url.pathname === "/v1/models") return send(res, 200, { object: "list", data: mine().map(model) });
  if (req.method === "GET" && url.pathname.startsWith("/v1/models/")) {
    let id;
    try { id = decodeURIComponent(url.pathname.slice("/v1/models/".length)); } catch { return fail(res, 400, "invalid_request_error", "кривое имя задачи в адресе"); }
    return mine().includes(id) ? send(res, 200, model(id)) : fail(res, 404, "not_found_error", `задачи «${id}» нет`);
  }
  if (req.method === "POST" && url.pathname === "/v1/chat/completions") return chat(req, res, app, "openai");
  if (req.method === "POST" && url.pathname === "/v1/messages") return chat(req, res, app, "anthropic");
  if (req.method === "POST" && url.pathname === "/v1/audio/transcriptions") return transcribe(req, res, app, url);
  if (req.method === "POST" && url.pathname === "/v1/audio/stream") return stream(req, res, app, url);
  return fail(res, 404, "not_found_error", "нет такого метода в API v1");
}

const onRequest = (req, res) => handle(req, res).catch((e) => { log("ошибка", e.stack); fail(res, 500, "api_error", "внутренняя ошибка"); });
const server = http.createServer(onRequest);
server.listen(PORT, "127.0.0.1", () => log(`слушаю 127.0.0.1:${PORT}`));
try { fs.mkdirSync(path.dirname(SOCK), { recursive: true }); fs.rmSync(SOCK, { force: true }); } catch {}
const sockServer = http.createServer(onRequest);
sockServer.listen(SOCK, () => { fs.chmodSync(SOCK, 0o666); log("слушаю", SOCK); });

// Node в контейнере — PID 1: без своего обработчика SIGTERM игнорируется,
// и каждый stop ждал бы 10 с до SIGKILL.
process.on("SIGTERM", () => {
  log("останавливаюсь");
  server.close(); sockServer.close();
  setTimeout(() => process.exit(0), 5000).unref();
  server.closeIdleConnections?.(); sockServer.closeIdleConnections?.();
});
