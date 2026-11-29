# SPDX-License-Identifier: LGPL-2.1-or-later
# Образ распознавания речи DevUz на GigaAM Multilingual v2 (MIT): onnxruntime
# (процессор) и наш маленький сервер (server.py, engine.py) — тот же HTTP,
# что у whisper-server, на сокете для «Ядра». Без torch, без кода авторов
# модели и без загрузок во время работы. Собирается в Actions на закреплённой
# основе Debian 13 и подписывается нашим ключом, как остальные образы служб.
# Модель — отдельно: каталог с подписанным манифестом (format: onnx-gigaam),
# его готовит tools/stt-gigaam-model/export.py.
#
# onnxruntime — колесо с PyPI (MIT), закреплено версией и sha256, без pip:
# просто распаковываем. Пакет Debian 13 (1.21) держит в памяти и веса float16,
# и развёрнутые float32 — 6,4 ГБ против 3,1 ГБ у 1.32 на той же модели
# (замер 28.11), и сыплет в журнал «Schema error» при каждом запуске.
ARG BASE=mirror.gcr.io/library/debian@sha256:a72b4433de1cf7d6bae0c4cee74d0547f58601a643b3375f070c51600d63b6b2
FROM ${BASE} AS ort
ARG ORT_URL=https://files.pythonhosted.org/packages/92/74/1f7c51522822e93aa91f633ebcd75688e2deebeca5901b2e6da8a8c5ad7c/onnxruntime-1.32.0-cp313-cp313-manylinux_2_28_x86_64.whl
ARG ORT_SHA256=02ea12a28c069ea8510093d95a7f6ff8126bfd9fc5c0d3381c03b80fb2b424ba
# Детектор речи — Silero VAD v6.2.1 (MIT), граф ONNX ~2,3 МБ, закреплён
# коммитом выпуска и sha256 (vad.py; потоку суфлёра и нарезке записей).
ARG VAD_URL=https://raw.githubusercontent.com/snakers4/silero-vad/7e30209a3e901f9842f81b225f3e93d8199902b1/src/silero_vad/data/silero_vad.onnx
ARG VAD_SHA256=1a153a22f4509e292a94e67d6f9b85e8deb25b4988682b7e174c65279d8788e3
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl python3 \
 && rm -rf /var/lib/apt/lists/*
RUN curl -fsSL -o /ort.whl "$ORT_URL" \
 && echo "$ORT_SHA256  /ort.whl" | sha256sum --strict -c - \
 && mkdir /site && python3 -I -c 'import zipfile; zipfile.ZipFile("/ort.whl").extractall("/site")' \
 && curl -fsSL -o /silero_vad.onnx "$VAD_URL" \
 && echo "$VAD_SHA256  /silero_vad.onnx" | sha256sum --strict -c - \
 && rm -rf /site/onnxruntime/tools /site/onnxruntime/quantization /site/onnxruntime/transformers /site/onnxruntime/backend

FROM ${BASE}
# numpy — из Debian 13; opusdec — голосовые Telegram и WhatsApp (OGG/Opus);
# flac и mpg123 — FLAC и MP3 (их whisper-server читает сам, у нас — так);
# curl — проверка здоровья.
RUN apt-get update && apt-get install -y --no-install-recommends python3-numpy opus-tools flac mpg123 curl \
 && rm -rf /var/lib/apt/lists/*
COPY --from=ort /site /usr/local/lib/devuz-stt/site
COPY --from=ort /silero_vad.onnx /usr/local/lib/devuz-stt/silero_vad.onnx
COPY engine.py server.py stream.py vad.py /usr/local/lib/devuz-stt/
COPY entry /usr/local/bin/devuz-stt
RUN chmod -R a+rX /usr/local/lib/devuz-stt && chmod 755 /usr/local/bin/devuz-stt \
 && cd / && python3 -I -c 'import sys; sys.path.insert(0, "/usr/local/lib/devuz-stt"); import server, vad, onnxruntime; print("onnxruntime", onnxruntime.__version__, onnxruntime.get_available_providers()); print("VAD", len(vad.Silero("/usr/local/lib/devuz-stt/silero_vad.onnx").feed(vad.np.zeros(1600, "f4"))))'
ENTRYPOINT ["/usr/local/bin/devuz-stt"]
