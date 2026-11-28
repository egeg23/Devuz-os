# SPDX-License-Identifier: LGPL-2.1-or-later
"""Сервер речи GigaAM для «Ядра»: тот же HTTP, что у whisper-server.

Слушает только сокет (по умолчанию /run/stt/stt.sock, 0600): сети у
контейнера нет, ключа у сервера нет — к нему ходит только «Ядро».
  GET  /health     — 200, когда модель загружена (сокет появляется после);
  POST /inference  — multipart/form-data, как шлёт «Ядро»: file (запись),
                     language (ru, uz, en, … или auto), response_format и
                     temperature — принимаются и не нужны.
Ответ — как verbose_json whisper-server: text, language (если задан, при
auto — null: GigaAM язык не называет), duration, segments [{id, start,
end, text}]. Ошибка — код 4xx/5xx и {"error": "…"}.
Распознавание — по одной записи за раз (модель одна, «Ядро» и так ставит
речь в очередь), проверка здоровья отвечает и во время работы.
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
import engine  # noqa: E402

MAX_BODY = 64 << 20  # «Ядро» само не пускает больше 50 МБ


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
            return self.reply(200, {"status": "ok"})
        self.reply(404, {"error": "нет такого пути"})

    def do_POST(self):
        if self.path.split("?")[0] != "/inference":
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
            with srv.lock:
                r = srv.engine.transcribe(x, lang)
        except Exception as e:
            return self.reply(500, {"error": f"распознавание упало: {type(e).__name__}: {str(e)[:200]}"})
        print(f"devuz-stt-gigaam: {r['duration']:.1f} с записи за {time.time() - t0:.1f} с, язык {lang}", flush=True)
        self.reply(200, {"task": "transcribe", "language": None if lang == "auto" else lang,
                         "duration": r["duration"], "text": r["text"],
                         "segments": [dict(id=i, **s) for i, s in enumerate(r["segments"])]})


class Server(socketserver.ThreadingMixIn, socketserver.UnixStreamServer):
    daemon_threads = True

    def __init__(self, path, eng):
        self.engine, self.lock = eng, threading.Lock()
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


def main():
    model = os.environ.get("STT_MODEL")
    if not model:
        sys.exit("нет STT_MODEL — модель не проверена")
    sock = os.environ.get("STT_SOCKET", "/run/stt/stt.sock")
    t0 = time.time()
    eng = engine.Engine(model, int(os.environ.get("STT_THREADS", "4")))
    print(f"devuz-stt-gigaam: модель {model} загружена за {time.time() - t0:.1f} с", flush=True)
    srv = Server(sock, eng)
    print(f"devuz-stt-gigaam: слушаю {sock}", flush=True)
    srv.serve_forever()


if __name__ == "__main__":
    socket.setdefaulttimeout(None)
    main()
