#!/usr/bin/env python3
# SPDX-License-Identifier: LGPL-2.1-or-later
"""Проверки службы речи GigaAM без модели и без onnxruntime (секунды, на
раннере до сборки): разбор звука, признаки, нарезка, словарь, сервер на
сокете с подставным движком. Совпадение признаков и текста с torch авторов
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


class FakeEngine:
    languages = ["ru", "en", "uz"]

    def __init__(self):
        self.calls = []

    def transcribe(self, x, lang):
        self.calls.append((len(x), lang))
        return {"text": "привет мир", "duration": round(len(x) / SR, 3),
                "segments": [{"start": 0.0, "end": round(len(x) / SR, 2), "text": "привет мир"}]}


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
        self.assertEqual(ask(self.sock, "GET", "/health"), (200, {"status": "ok"}))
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

    def test_multipart_parser(self):
        ctype, body = core_multipart(b"\r\n--devuz-not-boundary\r\nAUDIO\r\n", "ru")
        f = server.parse_multipart(ctype, body)
        self.assertEqual(f["file"], b"\r\n--devuz-not-boundary\r\nAUDIO\r\n")
        self.assertEqual(f["language"], b"ru")


if __name__ == "__main__":
    unittest.main(verbosity=2)
