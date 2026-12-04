#!/bin/bash
# SPDX-License-Identifier: LGPL-2.1-or-later
# Проверка моделей на раннере (без загрузки образа, секунды): защита от
# отката номера выпуска и установка через <имя>.new с подменой каталога.
# Ключ подписи — новый на каждый прогон, во временном каталоге, никуда не
# сохраняется.
set -u
cd "$(dirname "$0")/.." || exit 1
V=$PWD/mkosi.extra/usr/lib/devuz/models-verify
I=$PWD/mkosi.extra/usr/lib/devuz/models-install
t=$(mktemp -d); trap 'rm -rf "$t"' EXIT
fail=0
ok() { echo "ok   $1"; }
bad() { echo "FAIL $1"; fail=1; }

export GNUPGHOME="$t/gnupg"; mkdir -m 700 "$GNUPGHOME"
gpg --batch -q --passphrase '' --quick-gen-key "DevUz runner models <noreply@devuz.invalid>" ed25519 sign 1d 2>/dev/null
gpg --export >"$t/models.gpg"
export DEVUZ_MODELS_ROOT="$t/models" DEVUZ_MODELS_STAMPS="$t/stamps" \
       DEVUZ_MODELS_RELEASES="$t/release" DEVUZ_MODELS_KEYRING="$t/models.gpg" \
       DEVUZ_MODELS_VERIFY="$V"

# Пакет модели: веса (свои байты на выпуск) и подписанный манифест.
pack() { # каталог выпуск [строки-манифеста-вместо-release]
    local d=$1 rel=$2 relline=${3-"release: $2"}
    mkdir -p "$d"; head -c 65536 /dev/urandom >"$d/w.gguf"
    printf 'name: tiny\n%sversion: %s\nlicense: MIT\nformat: gguf\nsha256 %s %s w.gguf\n' \
        "${relline:+$relline$'\n'}" "$rel" "$(sha256sum <"$d/w.gguf" | cut -d' ' -f1)" "$(stat -c %s "$d/w.gguf")" >"$d/MANIFEST"
    gpg --batch -q --detach-sign --output "$d/MANIFEST.sig" "$d/MANIFEST"
}
pack "$t/r5" 5; pack "$t/r7" 7; pack "$t/r3" 3; pack "$t/r7b" 7
pack "$t/norel" 9 ""

# 1. Первая установка, потом новее.
out=$("$I" "$t/r5") && [ -d "$t/models/tiny" ] && [ "$(cat "$t/release/tiny")" = 5 ] &&
    ok "первая установка: $out" || bad "первая установка: $out"
cmp -s "$t/r5/w.gguf" "$t/models/tiny/w.gguf" || bad "веса r5 не на месте"
# Сервер модели держит старый файл открытым (как mmap) — после подмены он
# должен читать целые старые веса, а не смесь.
exec 8<"$t/models/tiny/w.gguf"
ino_old=$(stat -c %i "$t/models/tiny/w.gguf")
out=$("$I" "$t/r7") && [ "$(cat "$t/release/tiny")" = 7 ] && cmp -s "$t/r7/w.gguf" "$t/models/tiny/w.gguf" &&
    ok "обновление 5 → 7: $out" || bad "обновление 5 → 7: $out"
cmp -s "$t/r5/w.gguf" /dev/fd/8 && ok "открытый старый файл цел после подмены" || bad "старый открытый файл испорчен"
exec 8<&-
[ "$(stat -c %i "$t/models/tiny/w.gguf")" != "$ino_old" ] && ok "новые веса — другой файл, не переписанный старый" || bad "старый файл переписан на месте"
[ ! -e "$t/models/tiny.new" ] && ok "<имя>.new убран после подмены" || bad "<имя>.new остался"

# 2. Откат: старый подписанный манифест — отказ, рабочая модель не тронута.
if out=$("$I" "$t/r3" 2>&1); then bad "откат 7 → 3 принят: $out"
else
    case "$out" in *"откат: выпуск манифеста 3 меньше уже принятого 7"*) ok "откат 7 → 3 отвергнут: ${out##*ERROR }" ;;
        *) bad "откат отвергнут не по номеру выпуска: $out" ;; esac
fi
cmp -s "$t/r7/w.gguf" "$t/models/tiny/w.gguf" && [ ! -e "$t/models/tiny.new" ] &&
    ok "после отказа — рабочая модель 7, .new нет" || bad "после отказа модель испорчена"
# Тот же откат прямо в каталоге (подменили файлы руками) — проверка при загрузке.
rm -rf "$t/models/tiny"; cp -a "$t/r3" "$t/models/tiny"
if out=$("$V" --check tiny 2>&1); then bad "models-verify принял старый манифест: $out"
else case "$out" in *откат*) ok "models-verify: старый манифест в каталоге — отказ" ;; *) bad "models-verify: $out" ;; esac; fi
# Такой же номер — повтор, можно.
out=$("$I" "$t/r7b") && ok "тот же выпуск 7 — повтор принят" || bad "повтор выпуска 7 отвергнут: $out"
out=$("$V" --check tiny) && ok "проверка после повтора: $(printf "%s\n" "$out" | head -n1)" || bad "проверка после повтора: $out"
case "$out" in *штамп*) ok "штамп из проверки .new годен после переименования" ;; *) bad "после подмены хеши считались заново: $out" ;; esac

# 3. Без release: — отказ; битая подпись в .new — рабочая модель цела.
out=$("$I" "$t/norel" 2>&1) && bad "манифест без release: принят" ||
    { case "$out" in *release:*) ok "манифест без release: — отказ" ;; *) bad "без release: — $out" ;; esac; }
pack "$t/r9" 9; echo "# лишнее" >>"$t/r9/MANIFEST"
out=$("$I" "$t/r9" 2>&1) && bad "битая подпись принята" ||
    { case "$out" in *подпись*) ok "битая подпись в .new — отказ" ;; *) bad "битая подпись: $out" ;; esac; }
cmp -s "$t/r7b/w.gguf" "$t/models/tiny/w.gguf" && [ "$(cat "$t/release/tiny")" = 7 ] &&
    ok "рабочая модель и номер выпуска не тронуты" || bad "рабочая модель тронута"
# Испорченная запись номера выпуска — не «ноль», а отказ (проверить руками).
echo мусор >"$t/release/tiny"
out=$("$V" --check tiny 2>&1) && bad "испорченная запись выпуска принята" || ok "испорченная запись выпуска — отказ"

# 4. Модель речи: движок — по формату подписанного манифеста.
E=$PWD/mkosi.extra/usr/lib/devuz/stt-engine
export DEVUZ_MODELS_RUN="$t/run" DEVUZ_MODELS_STT_CFG="$t/stt-model"
spack() { # имя формат файл... — каталог в моделях, подписанный манифест
    local n=$1 f=$2 d="$t/models/$1" x; shift 2
    mkdir -p "$d"; printf 'name: %s\nrelease: 1\nversion: 1\nlicense: MIT\nformat: %s\n' "$n" "$f" >"$d/MANIFEST"
    for x in "$@"; do head -c 4096 /dev/urandom >"$d/$x"
        printf 'sha256 %s %s %s\n' "$(sha256sum <"$d/$x" | cut -d' ' -f1)" "$(stat -c %s "$d/$x")" "$x" >>"$d/MANIFEST"; done
    gpg --batch -q --detach-sign --output "$d/MANIFEST.sig" "$d/MANIFEST"
}
spack wsp ggml ggml-small.bin
spack gga onnx-gigaam config.json encoder.onnx encoder.data advance.onnx tokens.json
spack ggb onnx-gigaam config.json encoder.onnx encoder.data advance.onnx
spack ggx onnx-whatever w.bin
env_is() { [ "$(cat "$t/run/stt-env/stt.env" 2>/dev/null)" = "STT_MODEL=$1" ]; }
echo wsp >"$t/stt-model"; rm -rf "$t/run"
out=$("$V" --stt --engine whisper 2>&1) && env_is /models/wsp/ggml-small.bin &&
    ok "речь ggml, проверка whisper: сервер получает файл .bin" || bad "речь ggml: $out"
"$E" whisper >/dev/null && ! "$E" gigaam >/dev/null && [ "$("$E")" = whisper ] &&
    ok "stt-engine: модель ggml — служба whisper стартует, GigaAM пропускается" || bad "stt-engine при ggml"
rm -rf "$t/run"
out=$("$V" --stt --engine gigaam 2>&1) && [ ! -e "$t/run/stt-env/stt.env" ] &&
    case "$out" in *"движка whisper"*) true ;; *) false ;; esac &&
    ok "модель ggml, проверка GigaAM: подпись — да, дальше не смотрит и ничего не пишет" || bad "ggml, проверка GigaAM: $out"
echo gga >"$t/stt-model"
out=$("$V" --stt --engine gigaam 2>&1) && env_is /models/gga &&
    ok "речь onnx-gigaam, проверка GigaAM: сервер получает каталог модели" || bad "речь onnx-gigaam: $out"
"$E" gigaam >/dev/null && ! "$E" whisper >/dev/null && [ "$("$E")" = gigaam ] &&
    ok "stt-engine: модель onnx-gigaam — служба GigaAM стартует, whisper пропускается" || bad "stt-engine при onnx-gigaam"
out=$("$V" --stt --engine whisper 2>&1) && env_is /models/gga &&
    ok "модель GigaAM, проверка whisper: ничего не трогает" || bad "GigaAM, проверка whisper: $out"
echo ggb >"$t/stt-model"
for e in gigaam ""; do
    if out=$("$V" --stt ${e:+--engine "$e"} 2>&1); then bad "GigaAM без tokens.json принят (${e:-без --engine})"
    else case "$out" in *tokens.json*) ok "GigaAM без tokens.json — отказ (${e:-без --engine})" ;; *) bad "GigaAM без tokens.json: $out" ;; esac; fi
done
# Чужая подпись — отказ у обеих проверок, до формата.
cp "$t/models/gga/MANIFEST.sig" "$t/models/ggb/MANIFEST.sig"
for e in whisper gigaam; do
    out=$("$V" --stt --engine "$e" 2>&1) && bad "чужая подпись принята проверкой $e" ||
        { case "$out" in *подпись*) ok "чужая подпись — отказ у проверки $e" ;; *) bad "чужая подпись, $e: $out" ;; esac; }
done
echo ggx >"$t/stt-model"
out=$("$V" --stt 2>&1) && bad "неизвестный формат речи принят" ||
    { case "$out" in *onnx-whatever*) ok "неизвестный формат речи — отказ" ;; *) bad "неизвестный формат: $out" ;; esac; }
! "$E" whisper >/dev/null && ! "$E" gigaam >/dev/null && ok "stt-engine: неизвестный формат — не стартует ни одна служба" || bad "stt-engine при неизвестном формате"
echo ../gga >"$t/stt-model"
! "$E" gigaam >/dev/null && ok "stt-engine: имя с путём — отказ" || bad "stt-engine принял имя с путём"
out=$("$V" --check gga 2>&1) && bad "модель речи принята как модель чата" ||
    { case "$out" in *"модель речи"*) ok "onnx-gigaam как модель чата — отказ" ;; *) bad "onnx-gigaam как чат: $out" ;; esac; }
out=$("$V" --engine gigaam --check gga 2>&1) && bad "--engine без --stt принят" || ok "--engine без --stt — отказ"

# 5. Вторая модель речи — узбекская (режим «две модели»): только whisper,
#    свои настройки в stt-uz-env, основную модель не трогает.
export DEVUZ_MODELS_STT_UZ_CFG="$t/stt-model-uz"
rm -rf "$t/run"; echo wsp >"$t/stt-model-uz"
out=$("$V" --stt-uz 2>&1) && [ "$(cat "$t/run/stt-uz-env/stt.env" 2>/dev/null)" = "STT_MODEL=/models/wsp/ggml-small.bin" ] &&
    [ ! -e "$t/run/stt-env/stt.env" ] &&
    ok "узбекская модель ggml: настройки в stt-uz-env, основная не тронута" || bad "узбекская модель ggml: $out"
echo gga >"$t/stt-model-uz"; rm -rf "$t/run"
out=$("$V" --stt-uz 2>&1) && bad "узбекская модель GigaAM принята" ||
    { case "$out" in *"только whisper"*) [ ! -e "$t/run/stt-uz-env/stt.env" ] && ok "узбекская модель не whisper — отказ, ничего не записано" || bad "узбекская GigaAM: записано" ;; *) bad "узбекская GigaAM: $out" ;; esac; }
out=$("$V" --stt-uz --engine whisper 2>&1) && bad "--stt-uz с --engine принят" || ok "--stt-uz с --engine — отказ"
rm -f "$t/stt-model-uz"
A=$PWD/mkosi.extra/usr/lib/devuz/stt-uz-allowed
for c in lite pro jarvis; do
    printf '{"class":"%s","source":"hardware"}\n' "$c" >"$t/box.json"
    if DEVUZ_BOX_JSON="$t/box.json" "$A" >/dev/null; then got=да; else got=нет; fi
    want=да; [ "$c" = lite ] && want=нет
    [ "$got" = "$want" ] && ok "вторая модель речи на классе $c: $got" || bad "вторая модель речи на классе $c: $got"
done
DEVUZ_BOX_JSON="$t/nope.json" "$A" >/dev/null && bad "класс не определён — вторая модель запущена" || ok "класс не определён — вторая модель не запускается"
out=$("$V" --stt-uz 2>&1) && bad "узбекская модель без настройки принята" || ok "нет /etc/devuz/stt-model-uz — отказ"

# 6. Совместимость: engine: (сборка llama.cpp) и classes: (классы коробки).
export DEVUZ_MODELS_ENGINE_FILE="$t/llm-engine" DEVUZ_MODELS_BOX_JSON="$t/box6.json" DEVUZ_MODELS_RELEASES="$t/release6"
echo b12995 >"$t/llm-engine"; printf '{"class":"pro","source":"hardware"}\n' >"$t/box6.json"
pack "$t/e-ok" 1 $'release: 1\nengine: b12995\nclasses: lite pro'
pack "$t/e-new" 1 $'release: 1\nengine: b13100'
pack "$t/e-bad" 1 $'release: 1\nengine: latest'
pack "$t/c-lite" 1 $'release: 1\nclasses: lite'
pack "$t/c-bad" 1 $'release: 1\nclasses: pro gaming'
out=$("$V" --dir "$t/e-ok" tiny 2>&1) && ok "engine b12995 и класс pro в списке — принята" || bad "совместимая модель: $out"
out=$("$V" --dir "$t/e-new" tiny 2>&1) && bad "модель для движка новее принята" ||
    { case "$out" in *"обновите систему"*) ok "движок на коробке старее — отказ «обновите систему»" ;; *) bad "движок старее: $out" ;; esac; }
out=$("$V" --dir "$t/e-bad" tiny 2>&1) && bad "плохая строка engine: принята" || ok "engine: не bNNNN — отказ"
out=$("$V" --dir "$t/c-lite" tiny 2>&1) && bad "модель только для lite принята на pro" ||
    { case "$out" in *"эта коробка — pro"*) ok "модель не для этого класса — отказ" ;; *) bad "класс: $out" ;; esac; }
out=$("$V" --dir "$t/c-bad" tiny 2>&1) && bad "неизвестный класс принят" || ok "неизвестный класс в classes: — отказ"
rm -f "$t/box6.json"
out=$("$V" --dir "$t/e-ok" tiny 2>&1) && bad "класс не определён, а модель с classes: принята" || ok "класс коробки не определён — модель с classes: не ставим"
rm -f "$t/llm-engine"; printf '{"class":"pro"}\n' >"$t/box6.json"
out=$("$V" --dir "$t/e-ok" tiny 2>&1) && bad "нет файла движка, а engine: принят" || ok "сборка движка не записана — отказ"
out=$("$V" --dir "$t/r7" tiny 2>&1) && ok "модель без engine:/classes: — как раньше" || bad "старый манифест: $out"
[ "$(cat "$PWD/mkosi.extra/usr/share/devuz/llm-engine")" = "$(sed -n 's/^ARG LLAMA_TAG=//p' tools/images/llama/Dockerfile)" ] &&
    ok "llm-engine совпадает со сборкой образа llama" || bad "llm-engine и LLAMA_TAG разошлись"

[ "$fail" = 0 ] && echo "models-safe: OK" || { echo "models-safe: FAIL"; exit 1; }
