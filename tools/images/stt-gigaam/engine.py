# SPDX-License-Identifier: LGPL-2.1-or-later
"""Распознавание речи GigaAM Multilingual v2 (MIT) в ONNX — без torch.

Модель — каталог с подписанным MANIFEST (format: onnx-gigaam), его готовит
задача Actions из весов авторов (tools/stt-gigaam-model/export.py):
  config.json   — параметры признаков, языки, имена файлов;
  encoder.onnx  — кодировщик (признаки → проекции двух голов RNN-T),
  encoder.data  — его веса;
  advance.onnx  — жадное декодирование RNN-T обеих голов (цикл внутри графа);
  tokens.json   — словарь SentencePiece (кусок и вид по номеру).

Здесь — то, что авторы делают на torch вокруг графов (их код —
modeling_gigaam.py в ai-sage/GigaAM-Multilingual-v2, коммит
c21483b5e185ff32f6fb2e2c801f92f4e7fbfee8, MIT; повторено, а не скопировано):
  * лог-мел признаки: как torchaudio.transforms.MelSpectrogram(16 кГц,
    n_fft=win=320, hop=160, 64 мел, шкала HTK, без нормы, center=False,
    окно Ханна периодическое, мощность 2) и log(clamp(1e-9, 1e9));
  * вектор языка: слот 0 — auto, дальше языки по порядку из config.json;
  * сборка текста из кусков SentencePiece.
Совпадение с torch проверяет export.py в Actions (признаки и текст).

Записи длиннее ~25 с режутся по самым тихим местам: модель учили на
кусках до 30 с, а внимание у неё на всю запись.
"""
import json
import math
import os
import struct
import subprocess
import tempfile

import numpy as np

SR = 16000


class AudioError(ValueError):
    """Запись не прочитать: формат, обрезанный файл и т. п."""


# --- Звук ---------------------------------------------------------------

def _pcm(data, fmt, bits):
    if fmt == 3:  # IEEE float
        if bits == 32:
            return np.frombuffer(data, "<f4").astype(np.float32)
        if bits == 64:
            return np.frombuffer(data, "<f8").astype(np.float32)
    elif fmt == 1:
        if bits == 16:
            return np.frombuffer(data, "<i2").astype(np.float32) / 32768.0
        if bits == 8:
            return (np.frombuffer(data, np.uint8).astype(np.float32) - 128.0) / 128.0
        if bits == 24:
            b = np.frombuffer(data, np.uint8).reshape(-1, 3).astype(np.int32)
            v = b[:, 0] | (b[:, 1] << 8) | (b[:, 2] << 16)
            v = np.where(v >= 1 << 23, v - (1 << 24), v)
            return v.astype(np.float32) / float(1 << 23)
        if bits == 32:
            return np.frombuffer(data, "<i4").astype(np.float32) / 2147483648.0
    raise AudioError(f"WAV: кодировка {fmt}, {bits} бит не поддерживается")


def parse_wav(buf):
    """WAV (RIFF) → (моно float32, частота). Размер data, записанный неверно
    (потоковые записи пишут 0 или 0xFFFFFFFF), — берём до конца файла."""
    if len(buf) < 12 or buf[:4] != b"RIFF" or buf[8:12] != b"WAVE":
        raise AudioError("не WAV")
    pos, fmt = 12, None
    while pos + 8 <= len(buf):
        cid, size = buf[pos:pos + 4], struct.unpack("<I", buf[pos + 4:pos + 8])[0]
        body = pos + 8
        if cid == b"fmt ":
            if size < 16:
                raise AudioError("WAV: короткий заголовок fmt")
            code, ch, rate, _, align, bits = struct.unpack("<HHIIHH", buf[body:body + 16])
            if code == 0xFFFE and size >= 26:  # WAVE_FORMAT_EXTENSIBLE
                code = struct.unpack("<H", buf[body + 24:body + 26])[0]
            fmt = (code, ch, rate, align, bits)
        elif cid == b"data":
            if fmt is None:
                raise AudioError("WAV: data раньше fmt")
            code, ch, rate, align, bits = fmt
            if not ch or not rate or not align:
                raise AudioError("WAV: пустой заголовок")
            end = len(buf) if size in (0, 0xFFFFFFFF) or body + size > len(buf) else body + size
            n = (end - body) // align * align
            x = _pcm(buf[body:body + n], code, bits)
            if ch > 1:
                x = x.reshape(-1, ch).mean(axis=1)
            return x.astype(np.float32), rate
        pos = body + size + (size & 1)
    raise AudioError("WAV: нет данных")


def resample(x, sr_in, sr_out=SR, zeros=16, beta=8.6):
    """Окно-синк (окно Кайзера) с частотой среза по меньшей из частот.
    Медленнее полифазного, но без scipy и для речи точно хватает."""
    if sr_in == sr_out or len(x) == 0:
        return x.astype(np.float32)
    ratio = sr_out / sr_in
    cut = min(1.0, ratio)
    width = int(math.ceil(zeros / cut))
    n_out = int(math.floor(len(x) * ratio))
    xp = np.concatenate([np.zeros(width + 1, np.float64), x.astype(np.float64), np.zeros(width + 1, np.float64)])
    out = np.empty(n_out, np.float32)
    k = np.arange(-width, width + 1)
    block = 4096
    for s in range(0, n_out, block):
        t = np.arange(s, min(n_out, s + block)) / ratio
        base = np.floor(t).astype(np.int64)
        idx = base[:, None] + k[None, :]
        d = t[:, None] - idx
        w = np.clip(1 - (d / (width + 1)) ** 2, 0, None)
        h = cut * np.sinc(cut * d) * np.i0(beta * np.sqrt(w)) / np.i0(beta)
        out[s:s + len(t)] = (xp[idx + width + 1] * h).sum(axis=1)
    return out


def _tool(cmd, src_bytes, suffix):
    with tempfile.TemporaryDirectory(prefix="devuz-stt-") as d:
        src, dst = os.path.join(d, "in" + suffix), os.path.join(d, "out.wav")
        with open(src, "wb") as f:
            f.write(src_bytes)
        r = subprocess.run([*cmd(src, dst)], stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, timeout=600)
        if r.returncode != 0 or not os.path.exists(dst):
            raise AudioError(f"{cmd(src, dst)[0]}: не прочитал запись ({r.stderr.decode('utf-8', 'replace').strip()[:200]})")
        with open(dst, "rb") as f:
            return f.read()


def decode_audio(buf):
    """Байты записи → моно float32 16 кГц. Голосовые Telegram и WhatsApp
    (OGG/Opus) — opusdec; WAV — сами; FLAC — flac; MP3 — mpg123 (те же форматы,
    что у сервера whisper, кроме m4a)."""
    if buf[:4] == b"OggS":
        buf = _tool(lambda s, o: ["opusdec", "--quiet", "--rate", "16000", "--force-wav", s, o], buf, ".ogg")
    elif buf[:4] == b"fLaC":
        buf = _tool(lambda s, o: ["flac", "-d", "-s", "-f", "-o", o, s], buf, ".flac")
    elif buf[:3] == b"ID3" or (len(buf) > 1 and buf[0] == 0xFF and buf[1] & 0xE0 == 0xE0):
        buf = _tool(lambda s, o: ["mpg123", "-q", "-w", o, s], buf, ".mp3")
    if buf[:4] != b"RIFF":
        raise AudioError("формат записи не поддерживается: нужен WAV, OGG/Opus, FLAC или MP3")
    x, rate = parse_wav(buf)
    return resample(x, rate, SR)


# --- Признаки -----------------------------------------------------------

def _hz_to_mel(f):
    return 2595.0 * np.log10(1.0 + f / 700.0)


def _mel_to_hz(m):
    return 700.0 * (10.0 ** (m / 2595.0) - 1.0)


def mel_filters(sr=SR, n_fft=320, n_mels=64):
    """Треугольные фильтры HTK без нормы — как melscale_fbanks в torchaudio.
    Возвращает (n_fft//2+1, n_mels)."""
    n_freqs = n_fft // 2 + 1
    all_f = np.linspace(0, sr // 2, n_freqs)
    m = np.linspace(_hz_to_mel(0.0), _hz_to_mel(sr / 2.0), n_mels + 2)
    f = _mel_to_hz(m)
    diff = f[1:] - f[:-1]
    slopes = f[None, :] - all_f[:, None]
    down = -slopes[:, :-2] / diff[:-1]
    up = slopes[:, 2:] / diff[1:]
    return np.maximum(0.0, np.minimum(down, up))


class Features:
    def __init__(self, sr=SR, n_fft=320, win=320, hop=160, n_mels=64):
        if win != n_fft:
            raise ValueError("ожидается win_length = n_fft (так у GigaAM v2)")
        self.n_fft, self.hop, self.win = n_fft, hop, win
        self.window = 0.5 - 0.5 * np.cos(2 * np.pi * np.arange(win) / win)  # Ханн, периодическое
        self.fb = mel_filters(sr, n_fft, n_mels)

    def frames(self, n):
        return (n - self.win) // self.hop + 1 if n >= self.win else 0

    def __call__(self, x):
        """Моно float32 → (n_mels, кадры) float32."""
        x = np.asarray(x, np.float64)
        if len(x) < self.win:
            x = np.pad(x, (0, self.win - len(x)))
        fr = np.lib.stride_tricks.sliding_window_view(x, self.win)[::self.hop]
        spec = np.fft.rfft(fr * self.window, n=self.n_fft, axis=1)
        power = spec.real ** 2 + spec.imag ** 2
        mel = power @ self.fb
        return np.log(np.clip(mel, 1e-9, 1e9)).T.astype(np.float32)


# --- Нарезка длинной записи --------------------------------------------

def split_points(x, sr=SR, max_s=25.0, min_s=12.0):
    """Куски не длиннее max_s; граница — самое тихое место (по 100 мс)
    между min_s и max_s от начала куска. → [(начало, конец)] в отсчётах."""
    n, hop = len(x), sr // 100
    mx, mn = int(max_s * sr), int(min_s * sr)
    out, start = [], 0
    while n - start > mx:
        lo, hi = start + mn, start + mx
        seg = x[lo:hi].astype(np.float64)
        e = np.add.reduceat(seg * seg, np.arange(0, len(seg), hop)) if len(seg) else np.zeros(1)
        if len(e) >= 10:
            e = np.convolve(e, np.ones(10) / 10, mode="same")
        cut = lo + int(np.argmin(e)) * hop
        cut = min(max(cut, lo), hi)
        out.append((start, cut))
        start = cut
    out.append((start, n))
    return [(a, b) for a, b in out if b > a]


# --- Текст --------------------------------------------------------------

class Tokens:
    """Кусочки SentencePiece по номерам; виды: n — обычный, c — служебный
    (не печатается), u — неизвестный (« ⁇ », как у sentencepiece), b — байт <0xNN>."""

    def __init__(self, pieces, kinds):
        if len(pieces) != len(kinds) or set(kinds) - set("ncub"):
            raise ValueError("tokens.json: плохой словарь")
        self.pieces, self.kinds = pieces, kinds

    @classmethod
    def load(cls, path):
        with open(path, encoding="utf-8") as f:
            j = json.load(f)
        return cls(list(j["pieces"]), str(j["kinds"]))

    def decode(self, ids):
        out = bytearray()
        for i in ids:
            i = int(i)
            if i < 0 or i >= len(self.pieces):
                continue
            k, p = self.kinds[i], self.pieces[i]
            if k == "c":
                continue
            if k == "b":
                out.append(int(p[3:5], 16))
            elif k == "u":
                out += " ⁇ ".encode()
            else:
                out += p.replace("▁", " ").encode()
        return out.decode("utf-8", "replace").strip()


# --- Модель -------------------------------------------------------------

def language_vector(lang, languages, slots):
    v = np.zeros((1, slots), np.float32)
    if lang in (None, "", "auto"):
        v[0, 0] = 1.0
    else:
        if lang not in languages:
            raise ValueError(f"язык «{lang}» модель не знает")
        v[0, languages.index(lang) + 1] = 1.0
    return v


class Engine:
    def __init__(self, model_dir, threads=4):
        import onnxruntime as ort  # только тут: проверкам без модели он не нужен

        if hasattr(ort, "disable_telemetry_events"):
            ort.disable_telemetry_events()  # сети у контейнера и так нет

        with open(os.path.join(model_dir, "config.json"), encoding="utf-8") as f:
            self.cfg = c = json.load(f)
        if c.get("format") != "onnx-gigaam":
            raise ValueError("config.json: не onnx-gigaam")
        self.languages, self.slots = list(c["languages"]), int(c["num_slots"])
        self.feat = Features(c["sample_rate"], c["n_fft"], c["win_length"], c["hop_length"], c["n_mels"])
        self.head = list(c["heads"]).index(c.get("head", "e2e"))
        self.max_s = float(c.get("max_segment_s", 25))
        self.tokens = Tokens.load(os.path.join(model_dir, c["tokens"]))
        so = ort.SessionOptions()
        so.intra_op_num_threads = max(1, int(threads))
        so.inter_op_num_threads = 1
        so.log_severity_level = 3
        p = ["CPUExecutionProvider"]
        self.enc = ort.InferenceSession(os.path.join(model_dir, c["encoder"]), so, providers=p)
        self.adv = ort.InferenceSession(os.path.join(model_dir, c["advance"]), so, providers=p)
        self.enc_in = [i.name for i in self.enc.get_inputs()]
        self.adv_in = [i.name for i in self.adv.get_inputs()]
        if len(self.enc_in) != 3 or len(self.adv_in) != 2:
            raise ValueError(f"графы не той формы: {self.enc_in} {self.adv_in}")

    def text(self, x, lang="auto"):
        """Один кусок (≤ ~30 с) → текст."""
        feats = self.feat(x)[None]
        n = np.array([feats.shape[2]], np.int64)
        lens, proj = self.enc.run(None, {self.enc_in[0]: feats, self.enc_in[1]: n,
                                         self.enc_in[2]: language_vector(lang, self.languages, self.slots)})
        (toks,) = self.adv.run(None, {self.adv_in[0]: proj, self.adv_in[1]: lens.astype(np.int64)})
        row = toks[:, self.head, 0]
        return self.tokens.decode(row[row >= 0])

    def transcribe(self, x, lang="auto"):
        segs = []
        for a, b in split_points(x, SR, self.max_s, min(12.0, self.max_s / 2)):
            t = self.text(x[a:b], lang)
            if t:
                segs.append({"start": round(a / SR, 2), "end": round(b / SR, 2), "text": t})
        return {"text": " ".join(s["text"] for s in segs), "duration": round(len(x) / SR, 3), "segments": segs}
