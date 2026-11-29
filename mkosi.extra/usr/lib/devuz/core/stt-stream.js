// SPDX-License-Identifier: LGPL-2.1-or-later
// Живой поток речи в «Ядре» (договор v6): мелкие части без сети и без
// модели — их проверяет tests/core-stt.test.js на раннере.
//   lines()      — NDJSON от службы речи кусками → объекты;
//   Ring         — последние секунды PCM потока: окончательную фразу на
//                  узбекском «Ядро» вырезает отсюда и отдаёт второй модели;
//   wav()        — PCM s16le → WAV (для /inference);
//   Segmenter    — запасной путь, когда служба речи потока не умеет
//                  (whisper.cpp): фразы по паузам по громкости, как
//                  vad.Energy + stream.Session службы GigaAM (без
//                  промежуточного текста — только окончательные фразы).
"use strict";

function lines() {
  let tail = "";
  return (chunk) => {
    tail += chunk.toString("utf8");
    const parts = tail.split("\n");
    tail = parts.pop();
    if (tail.length > 1 << 20) tail = ""; // строка в мегабайт — не наша
    const out = [];
    for (const l of parts) { if (!l.trim()) continue; try { out.push(JSON.parse(l)); } catch {} }
    return out;
  };
}

class Ring {
  constructor(rate, seconds) { this.rate = rate; this.cap = rate * 2 * seconds; this.buf = Buffer.alloc(0); this.total = 0; }
  push(b) {
    this.total += b.length;
    this.buf = this.buf.length + b.length <= this.cap ? Buffer.concat([this.buf, b]) : Buffer.concat([this.buf, b]).subarray(-this.cap);
  }
  get seconds() { return Math.floor(this.total / 2) / this.rate; }
  // Отрезок [a, b) секунд от начала потока; что уже вытеснено — обрезается.
  slice(a, b) {
    const first = this.total - this.buf.length;
    const off = (s) => Math.max(first, Math.min(this.total, Math.round(s * this.rate) * 2)) - first;
    const x = off(a), y = off(b);
    return this.buf.subarray(x & ~1, y & ~1);
  }
}

function wav(pcm, rate) {
  const h = Buffer.alloc(44);
  h.write("RIFF", 0); h.writeUInt32LE(36 + pcm.length, 4); h.write("WAVE", 8);
  h.write("fmt ", 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write("data", 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

// Фразы по громкости: окно 32 мс, порог — над тишиной последних ~3 с
// (не ниже -70 дБ), речь — +9 дБ (вход) и +6,3 дБ (держится), тише -50 дБ —
// не речь. Фраза кончилась — пауза дольше pause; длиннее maxS (10 с) — режем.
class Segmenter {
  constructor(rate, { pause = 0.5, maxS = 10, preroll = 0.3, minSpeech = 0.2 } = {}) {
    this.rate = rate; this.win = rate === 8000 ? 256 : 512;
    this.pauseW = Math.max(1, Math.round(pause * rate / this.win));
    this.maxN = maxS * rate; this.preN = Math.round(preroll * rate);
    this.minW = Math.max(1, Math.round(minSpeech * rate / this.win));
    this.odd = Buffer.alloc(0); this.acc = []; this.n = 0; this.floor = [];
    this.inSpeech = false; this.speechW = 0; this.silW = 0; this.start = 0; this.lastEnd = 0;
  }
  prob(frame) {
    let e = 0;
    for (let i = 0; i < frame.length; i++) { const v = frame[i] / 32768; e += v * v; }
    const db = 10 * Math.log10(e / frame.length + 1e-12);
    this.floor.push(db); if (this.floor.length > 94) this.floor.shift();
    const base = Math.max(Math.min(...this.floor), -70);
    return db < -50 ? 0 : Math.min(1, Math.max(0, (db - base) / 18));
  }
  // PCM (Buffer) → [{start, end}] секунд законченных фраз.
  feed(b) {
    let x = this.odd.length ? Buffer.concat([this.odd, b]) : b;
    const out = [];
    const bytes = this.win * 2;
    let i = 0;
    for (; i + bytes <= x.length; i += bytes) {
      const fr = new Int16Array(x.buffer.slice(x.byteOffset + i, x.byteOffset + i + bytes));
      const p = this.prob(fr);
      const end = (this.n += this.win);
      if (!this.inSpeech) {
        if (p >= 0.5) { this.inSpeech = true; this.start = Math.max(0, end - this.win - this.preN); this.speechW = 1; this.silW = 0; this.lastEnd = end; }
        continue;
      }
      if (p >= 0.35) { this.speechW++; this.silW = 0; this.lastEnd = end; } else this.silW++;
      if (this.silW >= this.pauseW) { const u = this.close(this.lastEnd); if (u) out.push(u); }
      else if (end - this.start >= this.maxN) { const u = this.close(end); if (u) out.push(u); this.inSpeech = true; this.start = end; this.speechW = 1; }
    }
    this.odd = Buffer.from(x.subarray(i));
    return out;
  }
  close(endN) {
    const u = this.speechW >= this.minW ? { start: this.start / this.rate, end: endN / this.rate } : null;
    this.inSpeech = false; this.speechW = this.silW = 0;
    return u;
  }
  flush() { return this.inSpeech ? [this.close(Math.max(this.lastEnd, this.start))].filter(Boolean) : []; }
}

module.exports = { lines, Ring, wav, Segmenter };
