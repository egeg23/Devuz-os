# SPDX-License-Identifier: LGPL-2.1-or-later
# Образ АТС DevUz: Asterisk 22 (LTS, GPL-2.0) из пакетов Debian и наши
# сценарии — запуск АТС, запись итога звонка и разбор записей (расшифровка
# через «Ядро»). Один образ — две службы: devuz-svc-pbx (сама АТС) и
# devuz-svc-pbx-calls (разбор записей, без сети).
#
# Asterisk в Debian 13 нет (выпал из стабильной ветки ещё в Debian 12), он
# есть только в sid. Поэтому основа — Debian sid, закреплённая отпечатком,
# а пакеты — из снимка архива Debian на ту же дату (snapshot.debian.org):
# снимок не меняется, версия Asterisk закреплена, подпись архива apt
# проверяет ключами Debian из основы. Новая версия — PR с новым отпечатком
# основы, датой снимка (её пишет сама основа в sources) и версией Asterisk.
ARG BASE=mirror.gcr.io/library/debian@sha256:221cb1673dc474811ff69c5d40750ad1c7043b45df553072709a58328b6a156e
FROM ${BASE}
ARG SNAPSHOT=20261123T000000Z
ARG ASTERISK=1:22.10.1+dfsg+~cs6.17.60671434-1
# Снимок старше срока подписи Release — проверку срока выключаем, подпись
# остаётся. curl и jq — разбор записей (запрос к «Ядру» по сокету, ответ
# в JSON).
RUN rm -f /etc/apt/sources.list.d/* \
 && echo "deb [check-valid-until=no signed-by=/usr/share/keyrings/debian-archive-keyring.pgp] http://snapshot.debian.org/archive/debian/${SNAPSHOT} sid main" >/etc/apt/sources.list \
 && apt-get -o Acquire::Retries=5 update \
 && apt-get install -y --no-install-recommends "asterisk=${ASTERISK}" "asterisk-modules=${ASTERISK}" curl jq \
 && dpkg-query -W -f='${Version}\n' asterisk | grep -qxF "${ASTERISK}" \
 && for m in app_audiosocket res_audiosocket app_chanspy app_originate; do \
      test -f "/usr/lib/x86_64-linux-gnu/asterisk/modules/$m.so" || { echo "нет модуля $m (живой суфлёр)"; exit 1; }; done \
 && rm -rf /var/lib/apt/lists/* /usr/share/doc/* /usr/share/man/* \
           /usr/share/asterisk/sounds/* /etc/asterisk/* /var/lib/asterisk/* /var/spool/asterisk/*
COPY entry /usr/local/bin/devuz-pbx
COPY call-end /usr/local/bin/devuz-call-end
COPY calls /usr/local/bin/devuz-calls
COPY health /usr/local/bin/devuz-pbx-health
RUN chmod 755 /usr/local/bin/devuz-pbx /usr/local/bin/devuz-call-end /usr/local/bin/devuz-calls /usr/local/bin/devuz-pbx-health
ENTRYPOINT ["/usr/local/bin/devuz-pbx"]
