#!/bin/bash
# SPDX-License-Identifier: LGPL-2.1-or-later
# АТС на раннере, без ВМ и без Asterisk (секунды):
#  1. pbx-setup: верные файлы «Офиса» → настройки Asterisk; ошибки в файлах
#     ловятся с понятной строкой, пароль не попадает ни в одну строку вывода;
#     файрвол открывает только частные сети коробки и адреса оператора;
#     ничего не задано — АТС не нужна (ошибка, ничего не открыто).
#  2. devuz-call-end: итог звонка из набора, мусор в аргументах не проходит.
#  3. devuz-calls (разбор записей) с поддельным «Ядром» на сокете: записи
#     переносятся в папку дня по ролям, события для «Офиса», расшифровка двух
#     голосов отдельно и реплики вместе по времени, «Ядро» занято — повтор,
#     пропущенный звонок — без записей и без расшифровки.
#  4. pbx-clean: уборка старше срока хранения (по умолчанию 30 дней, 90 —
#     настройкой).
set -uo pipefail
cd "$(dirname "$0")/.."
root=$PWD
setup=$root/mkosi.extra/usr/lib/devuz/pbx-setup
clean=$root/mkosi.extra/usr/lib/devuz/pbx-clean
callend=$root/tools/images/pbx/call-end
worker=$root/tools/images/pbx/calls
w=$(mktemp -d); trap 'kill $(jobs -p) 2>/dev/null; rm -rf "$w"' EXIT
fail=0
ok() { echo "PBX-TEST $1 ok: $2"; }
bad() { echo "::error::PBX-TEST $1: $2"; fail=1; }

# --- 1. pbx-setup --------------------------------------------------------
etc=$w/etc run=$w/run; mkdir -p "$etc"
export DEVUZ_PBX_ETC=$etc DEVUZ_PBX_RUN=$run DEVUZ_PBX_CALLS_RUN=$w/crun DEVUZ_PBX_NOFW=1 DEVUZ_PBX_NOCORE=1
export DEVUZ_PBX_ADDRS="192.168.10.5/24 8.8.4.4/24 10.1.2.3/16 fe80::1/64 2001:db8::5/64"
out=$("$setup" 2>&1); rc=$?
if [ "$rc" != 0 ] && grep -q 'АТС не нужна' <<<"$out" && grep -q 'АТС не нужна' "$run/error"; then
    ok NOTHING "ни транка, ни телефонов — АТС не стартует, причина в /run/devuz/pbx/error"
else bad NOTHING "без настроек: код $rc, «$out»"; fi

pw1='Secret-phone-101'; pw2='Other.pass:202'; tpw='Trunk~pass!007'
printf '# телефоны\n101 %s Анна Каримова\n202 %s\n' "$pw1" "$pw2" >"$etc/phones.conf"
printf 'TRUNK_HOST=sip.operator.example\nTRUNK_USER=company1\nTRUNK_PASSWORD=%s\nTRUNK_NUMBER=+998712000000\nTRUNK_INBOUND=101\nTRUNK_ALLOW=203.0.113.0/24\n' "$tpw" >"$etc/trunk.conf"
printf 'RETENTION_DAYS=90\n' >"$etc/calls.conf"
out=$("$setup" 2>&1); rc=$?
c=$run/conf
if [ "$rc" = 0 ] && grep -q '^password = Secret-phone-101$' "$c/pjsip.conf" && grep -q "^password = $tpw\$" "$c/pjsip.conf" &&
   grep -q '^callerid = "Анна Каримова" <101>$' "$c/pjsip.conf" && grep -q '^server_uri = sip:sip.operator.example:5060$' "$c/pjsip.conf" &&
   grep -q '^ same => n,Dial(PJSIP/101,60)$' "$c/extensions.conf" && grep -q '^enabled = no$' "$c/manager.conf" &&
   grep -q '^autoload = no$' "$c/modules.conf" && grep -q 'RETENTION_DAYS=90' "$w/crun/calls.env" &&
   [ "$(stat -c %a "$run" "$c" "$c/pjsip.conf" | tr '\n' ' ')" = "700 700 600 " ]; then
    ok CONFIG "транк и два телефона → настройки Asterisk (0700/0600), AMI выключен, модули — только по списку"
else bad CONFIG "код $rc, вывод «$out»"; fi
if grep -qF -e "$pw1" -e "$pw2" -e "$tpw" <<<"$out"; then bad NO_SECRET_OUT "пароль в выводе pbx-setup"
else ok NO_SECRET_OUT "паролей в выводе нет"; fi
fw=$(cat "$run/firewall.txt")
if grep -qx 'lan4=192.168.10.5/24 10.1.2.3/16' <<<"$fw" && grep -qx 'lan6=fe80::1/64' <<<"$fw" && grep -q 'trunk4=.*203.0.113.0/24' <<<"$fw"; then
    ok FIREWALL_SETS "телефоны — только частные сети коробки (публичные адреса пропущены), оператор — его сети"
else bad FIREWALL_SETS "$fw"; fi
# Живой суфлёр (LIVE=1, договор v6): голос в мост через ChanSpy + AudioSocket.
if ! grep -q 'devuz-live' "$c/extensions.conf" && ! grep -q 'U(devuz-live-tx)' "$c/extensions.conf" && grep -q '^LIVE=0$' "$w/crun/calls.env"; then
    ok LIVE_OFF "по умолчанию суфлёр выключен: в плане набора его нет, LIVE=0"
else bad LIVE_OFF "$(grep -n live "$c/extensions.conf")"; fi
printf 'RETENTION_DAYS=90\nLIVE=1\n' >"$etc/calls.conf"
out=$("$setup" 2>&1); rc=$?
if [ "$rc" = 0 ] && grep -q '^\[devuz-live\]$' "$c/extensions.conf" && grep -q '^ same => n,Gosub(devuz-live,go,1(1))$' "$c/extensions.conf" &&
   grep -q '^ same => n,Dial(PJSIP/101,60,U(devuz-live-tx))$' "$c/extensions.conf" &&
   grep -q '^ same => n,Dial(PJSIP/${EXTEN}@devuz-trunk,120,U(devuz-live-tx))$' "$c/extensions.conf" &&
   grep -q '^exten => sock,1,AudioSocket(${DZ_UUID},127.0.0.1:9092)$' "$c/extensions.conf" &&
   grep -q '^ same => n,ChanSpy(${DZ_SPY},qosE)$' "$c/extensions.conf" &&
   grep -q '^ same => n,Set(DZ_LX=${CUT(CHANNEL,/,2)})$' "$c/extensions.conf" &&
   grep -qF ' same => n,System(echo ${DZ_LX} >/run/devuz-pbx-live/${DZ_LU}.t && mv -f /run/devuz-pbx-live/${DZ_LU}.t /run/devuz-pbx-live/${DZ_LU})' "$c/extensions.conf" &&
   grep -q '^load => app_audiosocket.so$' "$c/modules.conf" && grep -q '^LIVE=1$' "$w/crun/calls.env"; then
    ok LIVE_ON "LIVE=1: голос звонящего — сразу, ответившего — после ответа (U), AudioSocket только на 127.0.0.1:9092, внутренний номер голоса — меткой мосту (v6.1)"
else bad LIVE_ON "код $rc, «$out», $(grep -n -i live "$c/extensions.conf" | head -5)"; fi
printf 'RETENTION_DAYS=90\n' >"$etc/calls.conf"; "$setup" >/dev/null 2>&1
check_bad() { # ключ файл содержимое ожидаемое
    local good; good=$(cat "$etc/$2")
    printf '%s\n' "$3" >"$etc/$2"
    local o; o=$("$setup" --check 2>&1); local r=$?
    printf '%s\n' "$good" >"$etc/$2"
    if [ "$r" != 0 ] && grep -qF -- "$4" <<<"$o" && ! grep -qF -e 'pass with space' -e 'короткий' <<<"$o"; then ok "$1" "отказ: «${o#DEVUZ-PBX ERROR }»"
    else bad "$1" "код $r, «$o»"; fi
}
check_bad BAD_PHONE_PW phones.conf '101 pass with space' 'пароль'
check_bad BAD_PHONE_SEMI phones.conf '101 abc;defgh123' 'пароль'
check_bad BAD_NUMBER phones.conf '1234 Secret-phone-101' 'три цифры'
check_bad BAD_DUP phones.conf $'101 Secret-phone-101\n101 Secret-phone-102' 'уже есть'
check_bad BAD_KEY trunk.conf $'TRUNK_HOST=sip.example\nTRUNK_PASSWORD=Trunk~pass!007\nTRUNK_USER=a\nTRUNK_NUMBER=123\nEVIL=$(reboot)' 'неизвестный ключ'
check_bad BAD_INBOUND trunk.conf $'TRUNK_HOST=sip.example\nTRUNK_PASSWORD=Trunk~pass!007\nTRUNK_USER=a\nTRUNK_NUMBER=123\nTRUNK_INBOUND=555' 'не найден'
check_bad BAD_HOST trunk.conf $'TRUNK_HOST=sip.example;rm\nTRUNK_PASSWORD=Trunk~pass!007\nTRUNK_USER=a\nTRUNK_NUMBER=123' 'TRUNK_HOST'
check_bad BAD_DAYS calls.conf 'RETENTION_DAYS=400' 'RETENTION_DAYS'
check_bad BAD_LIVE calls.conf 'LIVE=yes' 'LIVE'
if [ -f "$c/pjsip.conf" ] && grep -q "^password = $tpw\$" "$c/pjsip.conf"; then ok KEEP_OLD "после ошибок в файлах прежние настройки на месте"
else bad KEEP_OLD "настройки пропали после --check"; fi
ino=$(stat -c %i "$c")
rm -f "$etc/trunk.conf"; "$setup" >/dev/null 2>&1
if [ "$(stat -c %i "$c")" = "$ino" ]; then ok SAME_DIR "папка настроек та же (она смонтирована в контейнер — reload видит новые файлы)"
else bad SAME_DIR "папку настроек подменили — работающая АТС её не увидит"; fi
if ! grep -q devuz-trunk "$c/pjsip.conf" && ! grep -q 'from-trunk' "$c/extensions.conf" && grep -q '^trunk4=$' "$run/firewall.txt"; then
    ok PHONES_ONLY "без транка — только внутренние звонки, оператору ничего не открыто"
else bad PHONES_ONLY "$(cat "$run/firewall.txt")"; fi

# --- 2. devuz-call-end -----------------------------------------------------
sp=$w/spool; mkdir -p "$sp"
DEVUZ_SPOOL=$sp "$callend" id=20261128-101500-1795842900 'dir=in' 'from=+99890$(id)1112233' to=998712000000 ext= start=1795842900 end=1795842960 talk=42 status=ANSWER
j=$sp/20261128-101500-1795842900.json
if jq -e '.from=="+99890id1112233" and .direction=="in" and .talk_s==42 and .status=="ANSWER"' "$j" >/dev/null 2>&1 && [ "$(stat -c %a "$j")" = 600 ]; then
    ok CALL_END "итог звонка: только буквы, цифры и «+», 0600"
else bad CALL_END "$(cat "$j" 2>&1)"; fi
if DEVUZ_SPOOL=$sp "$callend" id='../../x' dir=in 2>/dev/null; then bad CALL_END_ID "чужой id принят"; else ok CALL_END_ID "id не по образцу — отказ"; fi

# --- 3. разбор записей с поддельным «Ядром» -------------------------------
command -v opusenc >/dev/null || { echo "::error::нет opusenc (opus-tools)"; exit 1; }
tone() { python3 -c "
import struct,math,sys,wave
w=wave.open(sys.argv[1],'wb'); w.setnchannels(1); w.setsampwidth(2); w.setframerate(8000)
w.writeframes(b''.join(struct.pack('<h',int(8000*math.sin(i*float(sys.argv[2])/8000*6.283))) for i in range(8000*int(sys.argv[3]))))
" "$1" "$2" "$3"; }
id=20261128-101500-1795842900
for k in mix:300 rx:440 tx:550; do tone "$w/$k.wav" "${k#*:}" 2; opusenc --quiet "$w/$k.wav" "$sp/$id-${k%%:*}.opus"; done
# Второй звонок — не ответили (записи есть, но пустые по смыслу).
id2=20261128-102000-1795843200
DEVUZ_SPOOL=$sp "$callend" id=$id2 dir=in from=998901112233 to=998712000000 start=1795843200 end=1795843230 talk= status=NOANSWER
cp "$sp/$id-mix.opus" "$sp/$id2-mix.opus"
sha() { sha256sum <"$1" | cut -d' ' -f1; }
cat >"$w/map.json" <<EOF
{"$(sha "$sp/$id-rx.opus")": {"text":" Assalomu alaykum ","language":"uz","model":"stt-uz","segments":[{"start":0.4,"end":1.6,"text":"Assalomu alaykum"},{"start":5.0,"end":6.0,"text":"Rahmat"}]},
 "$(sha "$sp/$id-tx.opus")": {"text":"Здравствуйте","language":"ru","model":"stt","segments":[{"start":2.0,"end":3.5,"text":" Здравствуйте, чем помочь? "}]}}
EOF
cat >"$w/core.py" <<'EOF'
import hashlib, http.server, json, os, socketserver, sys
mp = json.load(open(sys.argv[2])); seen = set(); log = open(sys.argv[3], "a")
class H(http.server.BaseHTTPRequestHandler):
    def address_string(self): return "core"
    def log_message(self, *a): pass
    def do_POST(self):
        body = self.rfile.read(int(self.headers.get("content-length", 0)))
        h = hashlib.sha256(body).hexdigest()
        log.write(json.dumps({"path": self.path, "auth": self.headers.get("authorization"), "prio": self.headers.get("x-devuz-priority"), "sha": h}) + "\n"); log.flush()
        if h not in seen:  # первый раз — «Ядро» занято
            seen.add(h); code, out = 503, {"error": "busy"}
        elif h in mp: code, out = 200, mp[h]
        else: code, out = 400, {"error": "unknown"}
        b = json.dumps(out).encode()
        self.send_response(code); self.send_header("content-type", "application/json"); self.send_header("content-length", str(len(b))); self.end_headers(); self.wfile.write(b)
class S(socketserver.ThreadingMixIn, socketserver.UnixStreamServer): pass
if os.path.exists(sys.argv[1]): os.unlink(sys.argv[1])
S(sys.argv[1], H).serve_forever()
EOF
python3 "$w/core.py" "$w/core.sock" "$w/map.json" "$w/core.log" &
for i in $(seq 50); do [ -S "$w/core.sock" ] && break; sleep 0.1; done
printf 'tok-123\n' >"$w/token"; printf 'STT_LANGUAGE=auto\n' >"$w/calls.env"
export CALLS_SPOOL=$sp CALLS_DIR=$w/calls CORE_SOCKET=$w/core.sock CORE_TOKEN_FILE=$w/token CALLS_ENV=$w/calls.env CALLS_SETTLE=0 CALLS_ONCE=1 TZ=Asia/Tashkent
"$worker" >"$w/worker.log" 2>&1
d=$w/calls/2026-11-28/$id; d2=$w/calls/2026-11-28/$id2
if [ -f "$d/client.ogg" ] && [ -f "$d/operator.ogg" ] && [ -f "$d/call.ogg" ] && [ ! -e "$sp/$id.json" ] &&
   jq -e '.direction=="in" and .status=="answered" and .duration_s==42 and .transcript=="pending" and .speakers==["client","operator"] and .start=="2026-11-28T10:15:00+05:00"' "$d/call.json" >/dev/null &&
   [ "$(stat -c %a "$d" "$d/call.json" "$d/client.ogg" | tr '\n' ' ')" = "700 600 600 " ]; then
    ok CALL_FILED "входящий: записи по ролям (client — звонящий, operator — наш), call.json, 0700/0600"
else bad CALL_FILED "$(ls -la "$d" 2>&1; cat "$d/call.json" 2>&1; cat "$w/worker.log")"; fi
if jq -e '.status=="missed" and .transcript=="none" and .files=={}' "$d2/call.json" >/dev/null && [ "$(ls "$d2")" = call.json ] && ! ls "$sp"/*.opus 2>/dev/null; then
    ok MISSED "пропущенный: только call.json, записей и расшифровки нет"
else bad MISSED "$(ls "$d2" "$sp" 2>&1; cat "$d2/call.json")"; fi
if [ "$(jq -r 'select(.event=="call")|.id' "$w/calls/events/2026-11-28.jsonl" | sort | tr '\n' ' ')" = "$id $id2 " ]; then
    ok EVENT_CALL "события «call» для «Офиса» в events/2026-11-28.jsonl"
else bad EVENT_CALL "$(cat "$w/calls/events/2026-11-28.jsonl" 2>&1)"; fi
q=$sp/stt/$id
if [ -f "$q" ] && [ "$(cut -d' ' -f2 "$q")" = 1 ] && grep -q 'повтор через 60 с' "$w/worker.log"; then
    ok RETRY "«Ядро» занято (503) — повтор через минуту, звонок в очереди"
else bad RETRY "$(cat "$q" 2>&1; cat "$w/worker.log")"; fi
sed -i 's/ [0-9]*$/ 0/' "$q"          # время повтора пришло
"$worker" >>"$w/worker.log" 2>&1     # второй голос — снова 503 в первый раз
sed -i 's/ [0-9]*$/ 0/' "$q" 2>/dev/null
"$worker" >>"$w/worker.log" 2>&1
t=$d/transcript.json
if jq -e '[.replies[].speaker]==["client","operator","client"] and .replies[1].text=="Здравствуйте, чем помочь?" and .speakers.client.model=="stt-uz" and .speakers.client.text=="Assalomu alaykum" and .speakers.operator.language=="ru"' "$t" >/dev/null 2>&1 &&
   jq -e '.transcript=="ready"' "$d/call.json" >/dev/null && [ ! -e "$q" ] && ! ls "$d"/.*.stt.json 2>/dev/null; then
    ok TRANSCRIPT "два голоса расшифрованы отдельно, реплики вместе по времени: клиент, оператор, клиент"
else bad TRANSCRIPT "$(cat "$t" 2>&1; cat "$w/worker.log")"; fi
if jq -e 'select(.event=="transcript" and .status=="ready")' "$w/calls/events/2026-11-28.jsonl" >/dev/null; then ok EVENT_TRANSCRIPT "событие «transcript» — ready"
else bad EVENT_TRANSCRIPT "$(cat "$w/calls/events/2026-11-28.jsonl")"; fi
if [ "$(wc -l <"$w/core.log")" -ge 3 ] && jq -se 'all(.auth=="Bearer tok-123" and .prio=="night" and (.path|startswith("/v1/audio/transcriptions?model=stt&language=auto")))' "$w/core.log" >/dev/null; then
    ok CORE_REQUEST "к «Ядру»: токен pbx, приоритет night (ниже живых), задача stt, language=auto ($(wc -l <"$w/core.log") запросов)"
else bad CORE_REQUEST "$(cat "$w/core.log")"; fi
if grep -q -e 'Assalomu' -e 'Здравствуйте' "$w/worker.log"; then bad NO_TEXT_LOG "текст разговора в журнале"; else ok NO_TEXT_LOG "текста разговора в журнале нет"; fi

# --- 4. уборка ----------------------------------------------------------------
cd2=$w/clean; mkdir -p "$cd2/events"
for x in 2026-10-28 2026-10-29 2026-08-30 2026-11-28; do mkdir -p "$cd2/$x/a" "$cd2/live/$x"; : >"$cd2/events/$x.jsonl"; done
mkdir -p "$cd2/other"
DEVUZ_CALLS_DIR=$cd2 DEVUZ_PBX_CALLS_CONF=$w/none DEVUZ_TODAY=2026-11-28 "$clean" >/dev/null
if [ "$(cd "$cd2" && ls | tr '\n' ' ')" = "2026-10-29 2026-11-28 events live other " ] && [ "$(ls "$cd2/events" | tr '\n' ' ')" = "2026-10-29.jsonl 2026-11-28.jsonl " ] &&
   [ "$(ls "$cd2/live" | tr '\n' ' ')" = "2026-10-29 2026-11-28 " ]; then
    ok CLEAN_30 "по умолчанию 30 дней: 28.10 и раньше удалены (и реплики суфлёра), 29.10 и сегодня — на месте, чужое не тронуто"
else bad CLEAN_30 "$(ls -R "$cd2")"; fi
mkdir -p "$cd2/2026-08-30"; printf 'RETENTION_DAYS=90\n' >"$w/c90"
DEVUZ_CALLS_DIR=$cd2 DEVUZ_PBX_CALLS_CONF=$w/c90 DEVUZ_TODAY=2026-11-28 "$clean" >/dev/null
[ -d "$cd2/2026-08-30" ] && ok CLEAN_90 "срок 90 дней (облако DevUz): 30.08 на месте" || bad CLEAN_90 "$(ls "$cd2")"

[ "$fail" = 0 ] && echo "PBX-TEST OK" || echo "PBX-TEST FAIL"
exit "$fail"
