# SPDX-License-Identifier: LGPL-2.1-or-later
"""Детектор речи (VAD) для службы речи: Silero VAD v6.2.1 (MIT) в ONNX.

Файл модели (~2,3 МБ) лежит в образе службы, версия и sha256 закреплены в
Dockerfile. Обёртка повторяет OnnxWrapper авторов (utils_vad.py, MIT): окно
512 отсчётов на 16 кГц (256 на 8 кГц), к окну спереди — хвост прошлого окна
(64 / 32 отсчёта), состояние сети (2, 1, 128) переносится от окна к окну.
Ответ — вероятность речи на окно (32 мс).

Здесь же:
  * Energy — запасной «детектор» по громкости (модели нет — проверки на
    раннере без onnxruntime и служба без файла VAD);
  * split_by_vad — нарезка длинной записи по паузам, которые нашёл VAD
    (раньше — по самому тихому месту по громкости, engine.split_points).
"""
import numpy as np

ON, OFF = 0.5, 0.35  # пороги речи с гистерезисом, как в get_speech_timestamps авторов


class Silero:
    """Потоковый Silero VAD: feed(отсчёты) → вероятности по готовым окнам."""

    def __init__(self, path, sr=16000):
        import onnxruntime as ort  # только тут: проверкам без модели он не нужен

        if sr not in (8000, 16000):
            raise ValueError("VAD: частота 8000 или 16000")
        so = ort.SessionOptions()
        so.intra_op_num_threads = 1
        so.inter_op_num_threads = 1
        so.log_severity_level = 3
        self.sess = ort.InferenceSession(path, so, providers=["CPUExecutionProvider"])
        self.sr = sr
        self.window = 512 if sr == 16000 else 256
        self.ctx = 64 if sr == 16000 else 32
        self.reset()

    def reset(self):
        self.state = np.zeros((2, 1, 128), np.float32)
        self.context = np.zeros(self.ctx, np.float32)
        self.pending = np.zeros(0, np.float32)

    def feed(self, x):
        x = np.concatenate([self.pending, np.asarray(x, np.float32)])
        n = len(x) // self.window
        out = np.empty(n, np.float32)
        sr = np.array(self.sr, np.int64)
        for i in range(n):
            w = x[i * self.window:(i + 1) * self.window]
            inp = np.concatenate([self.context, w])[None]
            p, self.state = self.sess.run(None, {"input": inp, "state": self.state, "sr": sr})
            self.context = inp[0, -self.ctx:]
            out[i] = float(p[0, 0])
        self.pending = x[n * self.window:]
        return out


class Energy:
    """Запасной детектор: громкость окна → «вероятность» 0…1. Порог — от
    тишины в начале (минимум за последние ~3 с), но не ниже -50 дБ."""

    def __init__(self, sr=16000):
        self.sr = sr
        self.window = 512 if sr == 16000 else 256
        self.reset()

    def reset(self):
        self.pending = np.zeros(0, np.float32)
        self.floor = []

    def feed(self, x):
        x = np.concatenate([self.pending, np.asarray(x, np.float32)])
        n = len(x) // self.window
        out = np.empty(n, np.float32)
        for i in range(n):
            w = x[i * self.window:(i + 1) * self.window].astype(np.float64)
            db = 10 * np.log10(np.mean(w * w) + 1e-12)
            self.floor = (self.floor + [db])[-94:]
            base = max(min(self.floor), -70.0)
            # 0 дБ над тишиной → 0, +18 дБ и громче → 1; тише -50 дБ — не речь.
            out[i] = 0.0 if db < -50 else float(np.clip((db - base) / 18.0, 0, 1))
        self.pending = x[n * self.window:]
        return out


def speech_probs(vad, x):
    """Вся запись → вероятности по окнам (состояние детектора сбрасывается)."""
    vad.reset()
    p = vad.feed(x)
    vad.reset()
    return p


def split_by_vad(probs, n, window, sr=16000, max_s=25.0, min_s=12.0):
    """Куски записи не длиннее max_s для распознавания: граница — середина
    самой длинной паузы (вероятность < OFF) между min_s и max_s от начала
    куска, пауз нет — самое «нешумное» окно. Куски без речи вовсе (ни одного
    окна ≥ ON) отбрасываются: модель на тишине и шуме придумывает слова.
    → [(начало, конец)] в отсчётах."""
    probs = np.asarray(probs, np.float32)
    if len(probs) == 0:
        return [(0, n)] if n else []
    mx, mn = int(max_s * sr), int(min_s * sr)
    out, start = [], 0
    while n - start > mx:
        lo, hi = (start + mn) // window, min((start + mx) // window, len(probs))
        seg = probs[lo:hi]
        if len(seg) == 0:
            cut = start + mx
        else:
            quiet = seg < OFF
            best, best_len, i = None, 0, 0
            while i < len(seg):
                if quiet[i]:
                    j = i
                    while j < len(seg) and quiet[j]:
                        j += 1
                    if j - i > best_len:
                        best, best_len = (i + j) // 2, j - i
                    i = j
                else:
                    i += 1
            k = best if best is not None else int(np.argmin(seg))
            cut = (lo + k) * window
        cut = min(max(cut, start + mn), start + mx)
        out.append((start, cut))
        start = cut
    out.append((start, n))
    keep = []
    for a, b in out:
        p = probs[a // window:max(a // window + 1, (b + window - 1) // window)]
        if b > a and (len(p) == 0 or p.max() >= ON):
            keep.append((a, b))
    return keep
