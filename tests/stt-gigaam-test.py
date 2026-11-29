#!/usr/bin/env python3
# SPDX-License-Identifier: LGPL-2.1-or-later
"""Проверки службы речи GigaAM без модели и без onnxruntime (секунды, на
раннере до сборки): разбор звука, признаки, нарезка (и по паузам детектора
речи), словарь, живой поток (фразы, промежуточный и окончательный текст,
придержка медленной модели), сервер на сокете с подставным движком (поток
chunked → NDJSON, живой приоритет мимо ночного замка). Silero VAD —
настоящий — проверяется в образе (шаг «подписанный образ и модель на
раннере» в build.yml). Совпадение признаков и текста с torch авторов
проверяет export.py на настоящей модели (задача gigaam-model в build.yml).

Запуск: python3 -I tests/stt-gigaam-test.py  (нужен только numpy)."""
import json
import math
import os
import shutil
import socket
import stat
import struct
import sys
import tempfile
import threading
import unittest

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "tools", "images", "stt-gigaam"))
import engine  # noqa: E402
import server  # noqa: E402
import stream  # noqa: E402
import vad  # noqa: E402

SR = 16000


def wav_bytes(x, rate, ch=1, bits=16, fmt=1, ext=False, bad_size=False):
    x = np.asarray(x, np.float64)
    if ch > 1:
        x = np.repeat(x[:, None], ch, axis=1).reshape(-1)
    if fmt == 3:
        data = x.astype("<f4").tobytes()
    elif bits == 16:
        data = (np.clip(x, -1, 1 - 1 / 32768) * 32768).astype("<i2").tobytes()
    elif bits == 24:
        v = (np.clip(x, -1, 1 - 2 ** -23) * 2 ** 23).astype(np.int32)
        data = b"".join(struct.pack("<i", int(i))[:3] for i in v)
    else:
        raise ValueError
    align = ch * bits // 8
    code = 0xFFFE if ext else fmt
    fmtc = struct.pack("<HHIIHH", code, ch, rate, rate * align, align, bits)
    if ext:
        fmtc += struct.pack("<HHI", 22, bits, 0) + struct.pack("<H", fmt) + b"\x00" * 14
    size = 0xFFFFFFFF if bad_size else len(data)
    body = b"WAVE" + b"fmt " + struct.pack("<I", len(fmtc)) + fmtc + b"LIST" + struct.pack("<I", 4) + b"INFO" \
        + b"data" + struct.pack("<I", size) + data
    return b"RIFF" + struct.pack("<I", len(body)) + body


def tone(f, sec, rate, amp=0.5):
    t = np.arange(int(sec * rate)) / rate
    return amp * np.sin(2 * np.pi * f * t)


def peak_hz(x, rate):
    s = np.abs(np.fft.rfft(x * np.hanning(len(x))))
    return np.argmax(s) * rate / len(x)


class Audio(unittest.TestCase):
    def test_wav_kinds(self):
        x = tone(440, 0.5, SR)
        for kw in ({}, {"ch": 2}, {"bits": 24}, {"fmt": 3, "bits": 32}, {"ext": True}, {"bad_size": True}):
            y, rate = engine.parse_wav(wav_bytes(x, SR, **kw))
            self.assertEqual(rate, SR, kw)
            self.assertEqual(len(y), len(x), kw)
            self.assertLess(float(np.abs(y - x).max()), 1e-3, kw)

    def test_bad_wav(self):
        with self.assertRaises(engine.AudioError):
            engine.parse_wav(b"RIFF\x00\x00\x00\x00WAVEjunk")
        with self.assertRaises(engine.AudioError):
            engine.decode_audio(b"not audio at all")

    def test_resample(self):
        for rate in (8000, 22050, 44100, 48000):
            x = tone(1000, 1.0, rate)
            y = engine.resample(x, rate, SR)
            self.assertEqual(len(y), int(len(x) * SR / rate))
            self.assertAlmostEqual(peak_hz(y, SR), 1000, delta=3)
            mid = y[2000:-2000]
            self.assertAlmostEqual(float(np.sqrt(np.mean(mid ** 2))), 0.5 / math.sqrt(2), delta=0.01)
        # Выше новой частоты Найквиста — гасится, а не заворачивается.
        y = engine.resample(tone(11000, 1.0, 44100), 44100, SR)
        self.assertLess(float(np.sqrt(np.mean(y[2000:-2000] ** 2))), 0.01)

    def test_decode_wav_to_16k(self):
        y = engine.decode_audio(wav_bytes(tone(500, 1.0, 22050), 22050, ch=2))
        self.assertEqual(len(y), SR)
        self.assertEqual(y.dtype, np.float32)

    @unittest.skipUnless(shutil.which("opusenc") and shutil.which("opusdec"), "нет opus-tools")
    def test_ogg_opus(self):
        import subprocess
        with tempfile.TemporaryDirectory() as d:
            with open(f"{d}/a.wav", "wb") as f:
                f.write(wav_bytes(tone(700, 1.0, 48000), 48000))
            subprocess.run(["opusenc", "--quiet", f"{d}/a.wav", f"{d}/a.ogg"], check=True, stderr=subprocess.DEVNULL)
            with open(f"{d}/a.ogg", "rb") as f:
                y = engine.decode_audio(f.read())
        self.assertAlmostEqual(len(y) / SR, 1.0, delta=0.05)
        self.assertAlmostEqual(peak_hz(y[1000:-1000], SR), 700, delta=5)


class Features(unittest.TestCase):
    def test_shape_and_frames(self):
        f = engine.Features()
        for n in (320, 321, 480, 16000, 16123):
            m = f(np.zeros(n, np.float32))
            self.assertEqual(m.shape, (64, (n - 320) // 160 + 1))
        self.assertEqual(f(np.zeros(100, np.float32)).shape, (64, 1))  # короче окна — дополняем

    def test_silence_floor(self):
        m = engine.Features()(np.zeros(SR, np.float32))
        self.assertTrue(np.allclose(m, math.log(1e-9)))

    def test_tone_band(self):
        fb = engine.mel_filters()
        self.assertEqual(fb.shape, (161, 64))
        m = engine.Features()(tone(1000, 1.0, SR).astype(np.float32))
        band = int(np.argmax(m.mean(axis=1)))
        self.assertEqual(int(np.argmax(fb[20])), band)  # 1000 Гц — бин 20 при шаге 50 Гц

    def test_against_plain_dft(self):
        rnd = np.random.default_rng(1)
        x = rnd.standard_normal(2000).astype(np.float32) * 0.1
        m = engine.Features()(x)
        win = 0.5 - 0.5 * np.cos(2 * np.pi * np.arange(320) / 320)
        k = np.arange(161)[:, None] * np.arange(320)[None, :]
        dft = np.exp(-2j * np.pi * k / 320)
        fb = engine.mel_filters()
        for t in (0, 5, m.shape[1] - 1):
            fr = x[t * 160:t * 160 + 320].astype(np.float64) * win
            p = np.abs(dft @ fr) ** 2
            ref = np.log(np.clip(p @ fb, 1e-9, 1e9))
            self.assertLess(float(np.abs(ref - m[:, t]).max()), 1e-4)


class Split(unittest.TestCase):
    def test_short_one_piece(self):
        self.assertEqual(engine.split_points(np.zeros(10 * SR)), [(0, 10 * SR)])

    def test_cuts_at_quiet(self):
        rnd = np.random.default_rng(2)
        x = rnd.standard_normal(70 * SR) * 0.3
        for q in (18, 40, 61):  # тихие места
            x[q * SR:q * SR + SR // 2] = 0
        segs = engine.split_points(x)
        self.assertEqual(segs[0][0], 0)
        self.assertEqual(segs[-1][1], len(x))
        for (a, b), (c, _) in zip(segs, segs[1:]):
            self.assertEqual(b, c)
        for a, b in segs:
            self.assertLessEqual(b - a, 25 * SR)
        for a, b in segs[:-1]:
            self.assertTrue(np.all(x[b - SR // 20:b + SR // 20] == 0), f"граница {b / SR:.2f} с не в тишине")


class Tokens(unittest.TestCase):
    def test_decode(self):
        t = engine.Tokens(["<unk>", "<s>", "▁При", "вет", ",", "▁мир", "<0xD0>", "<0x96>"], "ucnnnnbb")
        self.assertEqual(t.decode([1, 2, 3, 4, 5]), "Привет, мир")
        self.assertEqual(t.decode([2, 6, 7]), "ПриЖ")
        self.assertEqual(t.decode([5, 0]), "мир ⁇")
        self.assertEqual(t.decode([99, -1, 5]), "мир")

    def test_bad_vocab(self):
        with self.assertRaises(ValueError):
            engine.Tokens(["a"], "nx")

    def test_language_vector(self):
        langs = ["ru", "en", "uz"]
        self.assertEqual(int(np.argmax(engine.language_vector("auto", langs, 32))), 0)
        self.assertEqual(int(np.argmax(engine.language_vector("uz", langs, 32))), 3)
        self.assertEqual(float(engine.language_vector("ru", langs, 32).sum()), 1.0)
        with self.assertRaises(ValueError):
            engine.language_vector("xx", langs, 32)


def speechy(sec, rate, seed=0):
    """«Речь» для детектора по громкости: шум с огибающей слогов."""
    rnd = np.random.default_rng(seed)
    t = np.arange(int(sec * rate)) / rate
    return (rnd.standard_normal(len(t)) * 0.2 * (0.6 + 0.4 * np.sin(2 * np.pi * 4 * t))).astype(np.float32)


def talk(rate, parts):
    """parts: [(«s»|«q», секунд)] → звук и где кончалась речь."""
    out, ends, starts, pos = [], [], [], 0
    for i, (k, sec) in enumerate(parts):
        x = speechy(sec, rate, i) if k == "s" else np.zeros(int(sec * rate), np.float32)
        if k == "s":
            starts.append(pos / rate)
            ends.append((pos + len(x)) / rate)
        out.append(x)
        pos += len(x)
    return np.concatenate(out), starts, ends


class Stream(unittest.TestCase):
    def run_session(self, rate, x, packet=0.1, **kw):
        seen = []
        ses = stream.Session(lambda y: seen.append(len(y)) or f"фраза {len(y) / SR:.1f}", vad.Energy(rate),
                             sr=rate, resample=engine.resample, **kw)
        ev = []
        step = int(packet * rate)
        for i in range(0, len(x), step):
            ev += ses.feed(x[i:i + step])
        ev += ses.flush()
        return ses, ev, seen

    def test_two_phrases_partial_and_final(self):
        for rate in (16000, 8000):
            x, starts, ends = talk(rate, [("q", 0.8), ("s", 2.5), ("q", 1.0), ("s", 1.6), ("q", 1.0)])
            ses, ev, _ = self.run_session(rate, x)
            fin = [e for e in ev if e["type"] == "final"]
            part = [e for e in ev if e["type"] == "partial"]
            self.assertEqual(len(fin), 2, ev)
            self.assertEqual([e["id"] for e in fin], [0, 1])
            for e, a, b in zip(fin, starts, ends):
                self.assertLess(abs(e["start"] - a), 0.45, e)  # с прероллом 0,3 с
                self.assertLess(abs(e["end"] - b), 0.15, e)
            self.assertTrue(part and part[0]["id"] == 0 and part[0]["start"] == fin[0]["start"], ev)
            self.assertEqual(ses.finals, 2)

    def test_end_of_stream_flushes(self):
        x, _, _ = talk(SR, [("q", 0.5), ("s", 1.5)])
        _, ev, _ = self.run_session(SR, x)
        self.assertEqual([e["type"] for e in ev][-1], "final")

    def test_silence_and_click(self):
        x, _, _ = talk(SR, [("q", 2.0), ("s", 0.05), ("q", 2.0)])
        _, ev, seen = self.run_session(SR, x)
        self.assertEqual([e for e in ev if e["type"] == "final"], [])

    def test_long_phrase_cut(self):
        x, _, _ = talk(SR, [("q", 0.5), ("s", 20.0), ("q", 1.0)])
        _, ev, seen = self.run_session(SR, x, max_s=8.0)
        fin = [e for e in ev if e["type"] == "final"]
        self.assertGreaterEqual(len(fin), 3, fin)
        for e in fin:
            self.assertLessEqual(e["end"] - e["start"], 8.1)
        for a, b in zip(fin, fin[1:]):
            self.assertAlmostEqual(a["end"], b["start"], delta=0.05)

    def test_final_ready_at_pause_start(self):
        """Окончательный текст считается с начала паузы и не считается дважды;
        речь продолжилась после короткой паузы — заготовка выброшена."""
        x, _, _ = talk(SR, [("q", 0.5), ("s", 0.5), ("q", 1.0)])
        _, ev, seen = self.run_session(SR, x)
        self.assertEqual([e["type"] for e in ev], ["final"])
        self.assertEqual(len(seen), 1)
        x, _, ends = talk(SR, [("q", 0.5), ("s", 0.5), ("q", 0.3), ("s", 0.5), ("q", 1.0)])
        _, ev, seen = self.run_session(SR, x)
        fin = [e for e in ev if e["type"] == "final"]
        self.assertEqual(len(fin), 1, ev)
        self.assertLess(abs(fin[0]["end"] - ends[-1]), 0.15)
        self.assertEqual(fin[0]["text"], f"фраза {seen[-1] / SR:.1f}")

    def test_slow_model_throttles_partials(self):
        """Распознавание медленнее речи — промежуточных меньше, поток не отстаёт."""
        x, _, _ = talk(SR, [("q", 0.5), ("s", 8.0), ("q", 1.0)])
        clock = [0.0]

        def slow(y):
            clock[0] += 2.0  # «распознавание» 2 с на любой кусок
            return "т"
        ses = stream.Session(slow, vad.Energy(SR), sr=SR, clock=lambda: clock[0])
        ev = []
        for i in range(0, len(x), SR // 10):
            ev += ses.feed(x[i:i + SR // 10])
        parts = sum(1 for e in ev if e["type"] == "partial")
        calls = clock[0] / 2.0
        self.assertLessEqual(calls, 4, f"распознаваний {calls}")  # без придержки было бы ~12


class SplitVad(unittest.TestCase):
    def test_cut_in_pause_and_drop_silence(self):
        w, n = 512, 70 * SR
        probs = np.full(n // w, 0.9, np.float32)
        for q in (18, 41):
            probs[q * SR // w:(q * SR + SR) // w] = 0.05
        probs[55 * SR // w:] = 0.01  # хвост без речи
        segs = vad.split_by_vad(probs, n, w)
        self.assertTrue(all(b - a <= 25 * SR for a, b in segs))
        self.assertTrue(abs(segs[0][1] / SR - 18.5) < 0.1, segs)
        self.assertTrue(abs(segs[1][1] / SR - 41.5) < 0.1, segs)
        self.assertLess(segs[-1][1], n)  # тишина в конце не распознаётся

    def test_short(self):
        self.assertEqual(vad.split_by_vad(np.full(10, 0.9), 5000, 512), [(0, 5000)])
        self.assertEqual(vad.split_by_vad(np.full(10, 0.1), 5000, 512), [])


class FakeEngine:
    languages = ["ru", "en", "uz"]

    def __init__(self):
        self.calls = []

    def transcribe(self, x, lang):
        self.calls.append((len(x), lang))
        return {"text": "привет мир", "duration": round(len(x) / SR, 3),
                "segments": [{"start": 0.0, "end": round(len(x) / SR, 2), "text": "привет мир"}]}


class TextEngine(FakeEngine):
    """Движок с кусками (как настоящий): text на кусок ≤ 25 с."""
    max_s = 25.0

    def text(self, x, lang):
        self.calls.append((len(x), lang))
        return f"кусок {len(x) / SR:.1f}"

    def transcribe(self, x, lang):  # настоящий сервер с text() его не зовёт
        raise AssertionError("transcribe не нужен")


def core_multipart(audio, lang):
    """Тело, как его собирает «Ядро» (server.js, transcribe)."""
    b = "devuz0123456789abcdef01234567"
    field = lambda k, v: f"--{b}\r\ncontent-disposition: form-data; name=\"{k}\"\r\n\r\n{v}\r\n"
    body = (field("response_format", "verbose_json") + field("temperature", "0.0") + field("language", lang)).encode() \
        + f"--{b}\r\ncontent-disposition: form-data; name=\"file\"; filename=\"audio\"\r\ncontent-type: application/octet-stream\r\n\r\n".encode() \
        + audio + f"\r\n--{b}--\r\n".encode()
    return f"multipart/form-data; boundary={b}", body


def ask(path, method, url, body=b"", ctype=None):
    s = socket.socket(socket.AF_UNIX)
    s.settimeout(30)
    s.connect(path)
    head = f"{method} {url} HTTP/1.1\r\nhost: stt\r\ncontent-length: {len(body)}\r\nconnection: close\r\n"
    if ctype:
        head += f"content-type: {ctype}\r\n"
    s.sendall(head.encode() + b"\r\n" + body)
    data = b""
    while True:
        c = s.recv(65536)
        if not c:
            break
        data += c
    s.close()
    head, _, rest = data.partition(b"\r\n\r\n")
    return int(head.split()[1]), json.loads(rest)


class Server(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.sock = os.path.join(self.dir, "stt.sock")
        open(self.sock, "w").close()  # старый файл на месте сокета убирается
        self.eng = FakeEngine()
        self.srv = server.Server(self.sock, self.eng)
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()

    def tearDown(self):
        self.srv.shutdown()
        self.srv.server_close()
        shutil.rmtree(self.dir)

    def test_socket_mode(self):
        st = os.stat(self.sock)
        self.assertTrue(stat.S_ISSOCK(st.st_mode))
        self.assertEqual(stat.S_IMODE(st.st_mode), 0o600)

    def test_health(self):
        self.assertEqual(ask(self.sock, "GET", "/health"), (200, {"status": "ok", "vad": "energy", "streams": 0}))
        self.assertEqual(ask(self.sock, "GET", "/nope")[0], 404)

    def test_inference_like_core(self):
        ctype, body = core_multipart(wav_bytes(tone(300, 2.0, 22050), 22050), "uz")
        code, j = ask(self.sock, "POST", "/inference", body, ctype)
        self.assertEqual(code, 200, j)
        self.assertEqual(j["text"], "привет мир")
        self.assertEqual(j["language"], "uz")
        self.assertAlmostEqual(j["duration"], 2.0, delta=0.01)
        self.assertEqual(j["segments"][0]["id"], 0)
        self.assertEqual(self.eng.calls, [(2 * SR, "uz")])
        ctype, body = core_multipart(wav_bytes(tone(300, 1.0, SR), SR), "auto")
        code, j = ask(self.sock, "POST", "/inference", body, ctype)
        self.assertEqual((code, j["language"]), (200, None))  # при auto язык не называем

    def test_errors(self):
        ctype, body = core_multipart(b"junk junk junk", "ru")
        code, j = ask(self.sock, "POST", "/inference", body, ctype)
        self.assertEqual(code, 400)
        self.assertIn("формат", j["error"])
        ctype, body = core_multipart(wav_bytes(tone(300, 1.0, SR), SR), "xx")
        self.assertEqual(ask(self.sock, "POST", "/inference", body, ctype)[0], 400)
        self.assertEqual(ask(self.sock, "POST", "/inference", b"x", "multipart/form-data; boundary=zz")[0], 400)
        self.assertEqual(ask(self.sock, "POST", "/inference", b"x", "text/plain")[0], 400)
        self.assertEqual(self.eng.calls, [])

    def test_stream_chunked(self):
        self.srv.engine = TextEngine()
        x, _, _ = talk(8000, [("q", 0.6), ("s", 2.0), ("q", 1.0), ("s", 1.2), ("q", 0.8)])
        pcm = (x * 32767).astype("<i2").tobytes()
        s = socket.socket(socket.AF_UNIX)
        s.settimeout(30)
        s.connect(self.sock)
        s.sendall(b"POST /stream?language=uz&rate=8000&pause=0.5 HTTP/1.1\r\nhost: stt\r\n"
                  b"x-devuz-priority: live\r\ntransfer-encoding: chunked\r\n\r\n")
        for i in range(0, len(pcm), 1601):  # нечётные куски: отсчёт режется пополам
            c = pcm[i:i + 1601]
            s.sendall(b"%x\r\n%s\r\n" % (len(c), c))
        s.sendall(b"0\r\n\r\n")
        data = b""
        while True:
            c = s.recv(65536)
            if not c:
                break
            data += c
        s.close()
        head, _, body = data.partition(b"\r\n\r\n")
        self.assertIn(b"200", head.split(b"\r\n")[0])
        self.assertIn(b"application/x-ndjson", head)
        lines, rest = [], body
        while rest:
            size, _, rest = rest.partition(b"\r\n")
            n = int(size, 16)
            if not n:
                break
            lines += [json.loads(l) for l in rest[:n].decode().splitlines()]
            rest = rest[n + 2:]
        types = [e["type"] for e in lines]
        self.assertEqual(types[0], "ready")
        self.assertEqual(types[-1], "end")
        fin = [e for e in lines if e["type"] == "final"]
        self.assertEqual(len(fin), 2, lines)
        self.assertEqual(fin[0]["language"], "uz")
        self.assertIn("partial", types)
        self.assertAlmostEqual(lines[-1]["duration"], len(x) / 8000, delta=0.01)
        self.assertEqual(ask(self.sock, "GET", "/health")[1]["streams"], 0)

    def test_stream_bad_args(self):
        self.srv.engine = TextEngine()
        self.assertEqual(ask(self.sock, "POST", "/stream?rate=44100")[0], 400)
        self.assertEqual(ask(self.sock, "POST", "/stream?language=xx")[0], 400)
        self.srv.max_streams = 0
        self.assertEqual(ask(self.sock, "POST", "/stream?rate=16000")[0], 503)

    def test_live_not_behind_night(self):
        """Длинная ночная запись держит замок — живой кусок идёт сразу."""
        self.srv.engine = TextEngine()
        with self.srv.lock:
            done = []
            t = threading.Thread(target=lambda: done.append(self.srv.text(np.zeros(SR, np.float32), "ru", "live")))
            t.start(); t.join(5)
            self.assertEqual(done, ["кусок 1.0"])
            t2 = threading.Thread(target=lambda: done.append(self.srv.text(np.zeros(SR, np.float32), "ru", "night")))
            t2.start(); t2.join(0.5)
            self.assertEqual(len(done), 1)  # ночной ждёт замок
        t2.join(5)
        self.assertEqual(len(done), 2)

    def test_inference_cuts_by_vad_fallback(self):
        self.srv.engine = TextEngine()
        x = np.concatenate([speechy(20, SR), np.zeros(SR // 2, np.float32), speechy(20, SR, 1)])
        ctype, body = core_multipart(wav_bytes(x, SR), "ru")
        code, j = ask(self.sock, "POST", "/inference", body, ctype)
        self.assertEqual(code, 200, j)
        self.assertEqual(len(j["segments"]), 2)
        self.assertTrue(all(b <= 25 * SR for b, _ in self.srv.engine.calls))

    def test_multipart_parser(self):
        ctype, body = core_multipart(b"\r\n--devuz-not-boundary\r\nAUDIO\r\n", "ru")
        f = server.parse_multipart(ctype, body)
        self.assertEqual(f["file"], b"\r\n--devuz-not-boundary\r\nAUDIO\r\n")
        self.assertEqual(f["language"], b"ru")


if __name__ == "__main__":
    unittest.main(verbosity=2)
