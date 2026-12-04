# SPDX-License-Identifier: LGPL-2.1-or-later
# Образ сервера модели DevUz: llama.cpp (MIT) — только llama-server, с двумя
# путями счёта в одном файле: видеоядро через Vulkan (Mesa RADV — AMD Strix
# Halo на Про и Лайт) и процессор (AVX2), если видеоядра нет или Vulkan его
# не видит. Какой путь — решает коробка (/usr/lib/devuz/llm-accel): даёт ли
# контейнеру /dev/dri и сколько слоёв отдать видеоядру.
#
# Собирается в Actions из закреплённого коммита llama.cpp на закреплённой
# основе Debian 13 и подписывается нашим ключом, как остальные образы служб.
# Пакеты — из снимка архива Debian на дату самой основы (её пишет основа в
# sources): снимок не меняется, версия Mesa закреплена и сверяется, подпись
# архива apt проверяет ключами Debian из основы. Обновить — PR с новым
# отпечатком основы, датой снимка, тегом и коммитом llama.cpp.
ARG BASE=mirror.gcr.io/library/debian@sha256:a72b4433de1cf7d6bae0c4cee74d0547f58601a643b3375f070c51600d63b6b2
ARG SNAPSHOT=20261104T212339Z
FROM ${BASE} AS snap
ARG SNAPSHOT
# Снимок старше срока подписи Release — проверку срока выключаем, подпись остаётся.
RUN rm -f /etc/apt/sources.list.d/* \
 && printf 'deb [check-valid-until=no signed-by=/usr/share/keyrings/debian-archive-keyring.pgp] http://snapshot.debian.org/archive/debian/%s %s main\n' \
      "$SNAPSHOT" trixie "$SNAPSHOT" trixie-updates >/etc/apt/sources.list \
 && printf 'deb [check-valid-until=no signed-by=/usr/share/keyrings/debian-archive-keyring.pgp] http://snapshot.debian.org/archive/debian-security/%s trixie-security main\n' \
      "$SNAPSHOT" >>/etc/apt/sources.list \
 && apt-get -o Acquire::Retries=5 update

FROM snap AS build
ARG LLAMA_TAG=b12995
ARG LLAMA_COMMIT=e86f02bcd58974baba75cc1f404486c0c7c7a111
# glslc и заголовки Vulkan/SPIR-V — только для сборки шейдеров.
RUN apt-get install -y --no-install-recommends build-essential cmake git ca-certificates \
      libvulkan-dev glslc spirv-headers
RUN git clone --depth 1 --branch "$LLAMA_TAG" https://github.com/ggml-org/llama.cpp /src \
 && test "$(git -C /src rev-parse HEAD)" = "$LLAMA_COMMIT"
# Один статический файл: без загрузки бэкендов на лету (GGML_BACKEND_DL),
# без веб-интерфейса и без скачивания его при сборке, без HTTPS (сервер
# слушает только 127.0.0.1, модели — с диска). Процессор — AVX2, как у
# образа речи: сборка под коробку, а не под машину сборки.
RUN cmake -S /src -B /b -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF -DGGML_NATIVE=OFF \
      -DGGML_AVX=ON -DGGML_AVX2=ON -DGGML_FMA=ON -DGGML_F16C=ON \
      -DGGML_VULKAN=ON -DGGML_BACKEND_DL=OFF \
      -DLLAMA_BUILD_TESTS=OFF -DLLAMA_BUILD_EXAMPLES=OFF -DLLAMA_BUILD_UI=OFF -DLLAMA_USE_PREBUILT_UI=OFF \
      -DLLAMA_OPENSSL=OFF \
 && cmake --build /b -j"$(nproc)" --target llama-server \
 && strip /b/bin/llama-server

FROM snap
ARG MESA=25.0.7-2+deb13u1
# libvulkan1 — загрузчик Vulkan; mesa-vulkan-drivers — RADV (AMD). Из
# драйверов оставляем только RADV: программный lavapipe отдал бы модель
# «видеоядру», которое на деле процессор, медленнее прямого пути; драйверы
# Intel и прочие коробке не нужны. curl — проверка здоровья.
RUN apt-get install -y --no-install-recommends libvulkan1 "mesa-vulkan-drivers=${MESA}" libgomp1 curl \
 && dpkg-query -W -f='${Version}\n' mesa-vulkan-drivers | grep -qxF "${MESA}" \
 && test -f /usr/share/vulkan/icd.d/radeon_icd.json \
 && find /usr/share/vulkan/icd.d -type f ! -name 'radeon_icd.json' -delete \
 && rm -f /usr/lib/x86_64-linux-gnu/libvulkan_lvp.so /usr/lib/x86_64-linux-gnu/libvulkan_intel*.so \
          /usr/lib/x86_64-linux-gnu/libvulkan_nouveau.so /usr/lib/x86_64-linux-gnu/libvulkan_virtio.so \
          /usr/lib/x86_64-linux-gnu/libvulkan_gfxstream.so /usr/lib/x86_64-linux-gnu/libvulkan_asahi.so \
          /usr/lib/x86_64-linux-gnu/libvulkan_broadcom.so /usr/lib/x86_64-linux-gnu/libvulkan_freedreno.so \
          /usr/lib/x86_64-linux-gnu/libvulkan_panfrost.so /usr/lib/x86_64-linux-gnu/libvulkan_powervr_mesa.so \
 && rm -rf /var/lib/apt/lists/* /usr/share/doc/* /usr/share/man/*
COPY --from=build /b/bin/llama-server /usr/local/bin/llama-server
# Тот же вход, что у образа llama.cpp, который он сменил: аргументы
# контейнера — аргументы llama-server, настройки — переменные LLAMA_ARG_*.
ENTRYPOINT ["/usr/local/bin/llama-server"]
