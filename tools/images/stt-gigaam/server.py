# SPDX-License-Identifier: LGPL-2.1-or-later
"""Сервер речи GigaAM для «Ядра»: тот же HTTP, что у whisper-server.

Слушает только сокет (по умолчанию /run/stt/stt.sock, 0600): сети у
контейнера нет, ключа у сервера нет — к нему ходит только «Ядро».
  GET  /health     — 200, когда модель загружена (сокет появляется после);
  POST /inference  — multipart/form-data, как шлёт «Ядро»: file (запись),
                     language (ru, uz, en, … или auto), response_format и
                     temperature — принимаются и не нужны.
  POST /stream?language=auto&rate=16000&pause=0.5
                   — живой поток (договор v6): тело — PCM s16le моно 8 или
                     16 кГц кусками (Transfer-Encoding: chunked), ответ —
                     NDJSON кусками по мере распознавания, строка на событие:
                     {"type":"ready"} сразу, {"type":"partial","id","start",
                     "text"} — фраза ещё идёт, {"type":"final","id","start",
                     "end","text","language"} — фраза кончилась (пауза),
                     {"type":"end","duration","finals"} — тело кончилось.
                     Фразы режет детектор речи (vad.py), почему псевдопоток —
                     stream.py.
Ответ — как verbose_json whisper-server: text, language (если задан, при
auto — null: GigaAM язык не называет), duration, segments [{id, start,
end, text}]. Ошибка — код 4xx/5xx и {"error": "…"}.
Приоритет — заголовок x-devuz-priority от «Ядра»: live (поток суфлёра,
голосовые «Офиса») идёт сразу, остальное — по одному куску записи за раз
(замок между кусками по 25 с: длинная ночная запись не держит живой поток
дольше одного куска). Проверка здоровья отвечает и во время работы.
Длинные записи режутся по паузам, которые нашёл детектор речи (Silero VAD,
файл в образе); куски без речи не распознаются.
"""
import json
import os
import socket
import socketserver
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler

_here = os.path.dirname(os.path.abspath(__file__))
sys.path[:0] = [_here, os.path.join(_here, "site")]  # onnxruntime — распакованное колесо
import numpy as np  # noqa: E402
import engine  # noqa: E402
import stream  # noqa: E402
import vad as vadmod  # noqa: E402

MAX_BODY = 64 << 20  # «Ядро» само не пускает больше 50 МБ
MAX_STREAM_S = 4 * 3600  # поток длиннее 4 часов — обрыв (звонок столько не длится)
LIVE = ("live",)


def parse_multipart(ctype, body):
    """multipart/form-data → {имя: байты}. Модуль cgi в Python 3.13 убран."""
    bnd = None
    for part in ctype.split(";")[1:]:
        k, _, v = part.strip().partition("=")
        if k.lower() == "boundary":
            bnd = v.strip('"')
    if not bnd:
        raise ValueError("multipart без boundary")
    out, delim = {}, b"--" + bnd.encode()
    for chunk in body.split(delim)[1:]:
        if chunk[:2] == b"--":
            break
        chunk = chunk[2:] if chunk[:2] == b"\r\n" else chunk
        head, sep, data = chunk.partition(b"\r\n\r\n")
        if not sep:
            continue
        if data.endswith(b"\r\n"):
            data = data[:-2]
        name = None
        for line in head.decode("utf-8", "replace").split("\r\n"):
            if line.lower().startswith("content-disposition:"):
                for p in line.split(";")[1:]:
                    k, _, v = p.strip().partition("=")
                    if k == "name":
                        name = v.strip('"')
        if name is not None:
            out[name] = data
    return out


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "devuz-stt-gigaam"
    sys_version = ""

    def address_string(self):  # у сокета Unix адреса клиента нет
        return "core"

    def log_message(self, fmt, *args):  # текст записей в журнал не пишем
        pass

    def reply(self, code, obj):
        b = json.dumps(obj, ensure_ascii=False).encode()
        self.send_response(code)
        self.send_header("content-type", "application/json; charset=utf-8")
        self.send_header("content-length", str(len(b)))
        self.end_headers()
        self.wfile.write(b)

    def do_GET(self):
        if self.path.split("?")[0] == "/health":
            return self.reply(200, {"status": "ok", "vad": self.server.vad_kind, "streams": self.server.streams})
        self.reply(404, {"error": "нет такого пути"})

    def prio(self):
        p = (self.headers.get("x-devuz-priority") or "").strip()
        return p if p in ("live", "chat", "staff", "night") else "night"

    def do_POST(self):
        path, _, query = self.path.partition("?")
        if path == "/stream":
            return self.stream(query)
        if path != "/inference":
            return self.reply(404, {"error": "нет такого пути"})
        try:
            n = int(self.headers.get("content-length") or "-1")
        except ValueError:
            n = -1
        if n < 0:
            self.close_connection = True
            return self.reply(411, {"error": "нужен content-length"})
        if n > MAX_BODY:
            self.close_connection = True
            return self.reply(413, {"error": "запись слишком большая"})
        body = self.rfile.read(n)
        try:
            form = parse_multipart(self.headers.get("content-type", ""), body)
        except ValueError as e:
            return self.reply(400, {"error": str(e)})
        audio = form.get("file")
        if not audio:
            return self.reply(400, {"error": "нет поля file"})
        lang = form.get("language", b"auto").decode("utf-8", "replace").strip() or "auto"
        srv = self.server
        if lang != "auto" and lang not in srv.engine.languages:
            return self.reply(400, {"error": f"язык «{lang}» модель не знает"})
        try:
            x = engine.decode_audio(audio)
        except engine.AudioError as e:
            return self.reply(400, {"error": str(e)})
        except Exception as e:  # opusdec завис и т. п.
            return self.reply(500, {"error": f"запись не прочитана: {type(e).__name__}"})
        t0 = time.time()
        try:
            r = srv.transcribe(x, lang, self.prio())
        except Exception as e:
            return self.reply(500, {"error": f"распознавание упало: {type(e).__name__}: {str(e)[:200]}"})
        print(f"devuz-stt-gigaam: {r['duration']:.1f} с записи за {time.time() - t0:.1f} с, язык {lang}", flush=True)
        self.reply(200, {"task": "transcribe", "language": None if lang == "auto" else lang,
                         "duration": r["duration"], "text": r["text"],
                         "segments": [dict(id=i, **s) for i, s in enumerate(r["segments"])]})

    # --- поток -----------------------------------------------------------
    def read_chunks(self):
        """Тело запроса кусками: chunked или content-length."""
        if "chunked" in (self.headers.get("transfer-encoding") or "").lower():
            while True:
                line = self.rfile.readline(1024)
                if not line:
                    return
                size = int(line.split(b";")[0].strip() or b"0", 16)
                if size == 0:
                    while self.rfile.readline(1024) not in (b"\r\n", b"\n", b""):
                        pass
                    return
                data = self.rfile.read(size)
                self.rfile.readline(8)
                if len(data) < size:
                    return
                yield data
        else:
            n = int(self.headers.get("content-length") or "0")
            while n > 0:
                data = self.rfile.read(min(n, 32768))
                if not data:
                    return
                n -= len(data)
                yield data

    def send_event(self, obj):
        b = (json.dumps(obj, ensure_ascii=False) + "\n").encode()
        self.wfile.write(b"%x\r\n%s\r\n" % (len(b), b))

    def stream(self, query):
        srv = self.server
        q = dict(p.partition("=")[::2] for p in query.split("&") if p)
        lang = q.get("language", "auto") or "auto"
        try:
            rate = int(q.get("rate", "16000"))
            pause = float(q.get("pause", "0.5"))
        except ValueError:
            rate, pause = 0, 0.0
        if rate not in (8000, 16000) or not 0.2 <= pause <= 3.0:
            self.close_connection = True
            return self.reply(400, {"error": "rate — 8000 или 16000, pause — 0.2–3 с"})
        if lang != "auto" and lang not in srv.engine.languages:
            self.close_connection = True
            return self.reply(400, {"error": f"язык «{lang}» модель не знает"})
        prio = self.prio()
        with srv.slock:
            if srv.streams >= srv.max_streams:
                self.close_connection = True
                return self.reply(503, {"error": f"потоков уже {srv.streams} — больше служба не берёт"})
            srv.streams += 1
        self.close_connection = True
        t0, stats = time.time(), None
        try:
            self.send_response(200)
            self.send_header("content-type", "application/x-ndjson; charset=utf-8")
            self.send_header("transfer-encoding", "chunked")
            self.send_header("cache-control", "no-cache")
            self.end_headers()
            self.send_event({"type": "ready", "rate": rate, "language": lang, "vad": srv.vad_kind, "partials": True})
            ses = stream.Session(lambda x: srv.text(x, lang, prio), srv.detector(rate), sr=rate, pause=pause,
                                 resample=engine.resample)
            odd = b""
            for data in self.read_chunks():
                data = odd + data
                cut = len(data) & ~1
                odd = data[cut:]
                if cut:
                    pcm = np.frombuffer(data[:cut], "<i2").astype(np.float32) / 32768.0
                    for ev in ses.feed(pcm):
                        self.final_lang(ev, lang)
                        self.send_event(ev)
                if ses.seconds > MAX_STREAM_S:
                    self.send_event({"type": "error", "error": "поток длиннее 4 часов"})
                    break
            for ev in ses.flush():
                self.final_lang(ev, lang)
                self.send_event(ev)
            stats = (ses.seconds, ses.finals, ses.busy_s)
            self.send_event({"type": "end", "duration": round(ses.seconds, 3), "finals": ses.finals})
            self.wfile.write(b"0\r\n\r\n")
        except (BrokenPipeError, ConnectionResetError):
            pass  # «Ядро» закрыло поток — это нормально
        except Exception as e:
            try:
                self.send_event({"type": "error", "error": f"{type(e).__name__}: {str(e)[:200]}"})
                self.wfile.write(b"0\r\n\r\n")
            except OSError:
                pass
        finally:
            with srv.slock:
                srv.streams -= 1
        if stats:
            print(f"devuz-stt-gigaam: поток {stats[0]:.1f} с, фраз {stats[1]}, распознавание {stats[2]:.1f} с, "
                  f"за {time.time() - t0:.1f} с, язык {lang}, {prio}", flush=True)

    @staticmethod
    def final_lang(ev, lang):
        if ev["type"] == "final":
            ev["language"] = None if lang == "auto" else lang


class Server(socketserver.ThreadingMixIn, socketserver.UnixStreamServer):
    daemon_threads = True

    def __init__(self, path, eng, vad_path=None, max_streams=4):
        self.engine, self.lock = eng, threading.Lock()
        self.slock, self.streams, self.max_streams = threading.Lock(), 0, max_streams
        self.vad_path = vad_path if vad_path and os.path.exists(vad_path) else None
        self.vad_kind = "silero" if self.vad_path else "energy"
        try:
            os.unlink(path)
        except FileNotFoundError:
            pass
        old = os.umask(0o077)
        try:
            super().__init__(path, Handler)
        finally:
            os.umask(old)
        os.chmod(path, 0o600)

    def detector(self, sr=16000):
        return vadmod.Silero(self.vad_path, sr) if self.vad_path else vadmod.Energy(sr)

    def text(self, x, lang, prio):
        """Один кусок (≤ 25 с). live — сразу, остальное — по одному за раз."""
        if prio in LIVE:
            return self.engine.text(x, lang)
        with self.lock:
            return self.engine.text(x, lang)

    def transcribe(self, x, lang, prio="night"):
        """Запись целиком: куски по паузам детектора речи, замок — на кусок."""
        if not hasattr(self.engine, "text"):  # подставной движок старых проверок
            with self.lock:
                return self.engine.transcribe(x, lang)
        max_s = float(getattr(self.engine, "max_s", 25.0))
        det = self.detector(engine.SR)
        if self.vad_path:
            cuts = vadmod.split_by_vad(vadmod.speech_probs(det, x), len(x), det.window, engine.SR, max_s, min(12.0, max_s / 2))
        else:
            cuts = engine.split_points(x, engine.SR, max_s, min(12.0, max_s / 2))
        segs = []
        for a, b in cuts:
            t = self.text(x[a:b], lang, prio)
            if t:
                segs.append({"start": round(a / engine.SR, 2), "end": round(b / engine.SR, 2), "text": t})
        return {"text": " ".join(s["text"] for s in segs), "duration": round(len(x) / engine.SR, 3), "segments": segs}


def main():
    model = os.environ.get("STT_MODEL")
    if not model:
        sys.exit("нет STT_MODEL — модель не проверена")
    sock = os.environ.get("STT_SOCKET", "/run/stt/stt.sock")
    t0 = time.time()
    eng = engine.Engine(model, int(os.environ.get("STT_THREADS", "4")))
    print(f"devuz-stt-gigaam: модель {model} загружена за {time.time() - t0:.1f} с", flush=True)
    vad_path = os.environ.get("STT_VAD", os.path.join(_here, "silero_vad.onnx"))
    srv = Server(sock, eng, vad_path, int(os.environ.get("STT_STREAMS", "16")))
    print(f"devuz-stt-gigaam: детектор речи — {srv.vad_kind}", flush=True)
    print(f"devuz-stt-gigaam: слушаю {sock}", flush=True)
    srv.serve_forever()


if __name__ == "__main__":
    socket.setdefaulttimeout(None)
    main()
