#!/bin/bash
# SPDX-License-Identifier: LGPL-2.1-or-later
# Класс коробки, путь счёта модели и память видеоядру — на раннере, по
# поддельным /sys и /proc (в ВМ видеоядра нет, а Strix Halo ещё не приехал):
#  - Strix Halo 128 ГБ → pro, vulkan, GTT ~120 ГБ; 64 ГБ → lite, vulkan;
#  - память, отданная BIOS видеоядру, считается к памяти коробки;
#  - NVIDIA → jarvis, cpu (CUDA — заготовка); ВМ → lite, cpu, GTT не пишется;
#  - заводская запись factory.json главнее железа, /etc/devuz/llm-accel=cpu
#    выключает видеоядро; llm-accel выбирает ровно одну службу модели и
#    без узла рендера уходит на процессор.
set -euo pipefail
cd "$(dirname "$0")/.."
bc=mkosi.extra/usr/lib/devuz/box-class
gm=mkosi.extra/usr/lib/devuz/gpu-memory
la=mkosi.extra/usr/lib/devuz/llm-accel
t=$(mktemp -d); trap 'rm -rf "$t"' EXIT
fail=0
ok() { echo "BOX-CLASS ok: $*"; }
bad() { echo "::error::box-class: $*"; fail=1; }

# box <имя> <ГБ памяти> [vendor:class[:vram_байт]]...
box() {
    local r=$t/$1 gb=$2; shift 2
    rm -rf "$r"; mkdir -p "$r/sys/bus/pci/devices" "$r/proc" "$r/etc/devuz" "$r/run" "$r/dev/dri"
    printf 'MemTotal:       %d kB\n' $(( gb * 1048576 - 300000 )) >"$r/proc/meminfo"
    local i=0
    for g in "$@"; do
        IFS=: read -r v c vr <<<"$g"
        local d=$r/sys/bus/pci/devices/0000:0$i:00.0
        mkdir -p "$d"; echo "$v" >"$d/vendor"; echo "$c" >"$d/class"
        [ -n "${vr:-}" ] && echo "$vr" >"$d/mem_info_vram_total"
        i=$((i + 1))
    done
}
run() { local r=$t/$1; DEVUZ_SYSFS=$r/sys DEVUZ_PROC=$r/proc DEVUZ_ETC=$r/etc DEVUZ_RUN=$r/run DEVUZ_BOX_NOSLICE=1 "$bc" >"$r/out"; }
gpu() { local r=$t/$1; DEVUZ_SYSFS=$r/sys DEVUZ_PROC=$r/proc DEVUZ_RUN=$r/run "$gm" >"$r/gpu.out"; }
field() { sed -n "s/.*\"$2\":\"\{0,1\}\([a-z0-9:.-]*\)\"\{0,1\}[,}].*/\1/p" "$t/$1/run/devuz/box/box.json"; }
expect() { # имя поле значение
    local got; got=$(field "$1" "$2")
    [ "$got" = "$3" ] || bad "$1: $2 = «$got», ждали «$3» ($(cat "$t/$1/run/devuz/box/box.json"))"
}

# Про: Strix Halo, 128 ГБ, BIOS отдал видеоядру 512 МБ.
box pro 128 0x1002:0x038000:536870912 0x1022:0x060000
run pro; gpu pro
expect pro class pro; expect pro gpu amd; expect pro accel vulkan; expect pro source hardware
pages=$(sed -n 's/.*pages_limit=\([0-9]*\).*/\1/p' "$t/pro/run/modprobe.d/devuz-amd-gtt.conf")
gtt_gb=$(( pages * 4 / 1048576 ))
[ "$gtt_gb" -ge 115 ] && [ "$gtt_gb" -le 120 ] && grep -q "page_pool_size=$pages" "$t/pro/run/modprobe.d/devuz-amd-gtt.conf" \
    && ok "Strix Halo 128 ГБ → pro, vulkan, GTT $gtt_gb ГБ ($(cat "$t/pro/gpu.out"))" || bad "GTT на Про: ${gtt_gb} ГБ"

# BIOS отдал видеоядру 96 ГБ: Linux видит 32, коробка всё равно Про.
box carve 32 0x1002:0x030000:103079215104
run carve
expect carve class pro; expect carve accel vulkan
[ "$(field carve ram_gb)" -ge 120 ] && ok "память видеоядра из BIOS считается: $(field carve ram_gb) ГБ → pro" || bad "carve: $(field carve ram_gb)"

# Лайт: Strix Halo 64 ГБ.
box lite 64 0x1002:0x038000
run lite; gpu lite
expect lite class lite; expect lite accel vulkan
pages=$(sed -n 's/.*pages_limit=\([0-9]*\).*/\1/p' "$t/lite/run/modprobe.d/devuz-amd-gtt.conf")
[ $(( pages * 4 / 1048576 )) -ge 54 ] && ok "Strix Halo 64 ГБ → lite, vulkan, GTT $(( pages * 4 / 1048576 )) ГБ" || bad "GTT на Лайт: $pages"

# Джарвис: NVIDIA, процессор Ryzen 9 — путь модели пока процессор, GTT не трогаем.
box jarvis 128 0x10de:0x030000 0x1022:0x060000
run jarvis; gpu jarvis
expect jarvis class jarvis; expect jarvis gpu nvidia; expect jarvis accel cpu
[ ! -e "$t/jarvis/run/modprobe.d/devuz-amd-gtt.conf" ] && ok "NVIDIA → jarvis, cpu, GTT не пишется" || bad "GTT на Джарвисе"

# ВМ: без видеоядра.
box vm 8 0x1234:0x030000
run vm; gpu vm
expect vm class lite; expect vm gpu none; expect vm accel cpu
[ ! -e "$t/vm/run/modprobe.d/devuz-amd-gtt.conf" ] && grep -q 'видеоядра AMD нет' "$t/vm/gpu.out" && ok "ВМ → lite, cpu, GTT не пишется" || bad "ВМ"

# Заводская запись главнее железа; запрет видеоядра.
box fac 64 0x1002:0x038000
printf '{"class": "pro", "serial": "DX1234", "model": "DevUz Box Pro"}\n' >"$t/fac/etc/devuz/factory.json"
run fac
expect fac class pro; expect fac source factory; expect fac accel vulkan
echo jarvis >"$t/fac/etc/devuz/box-class"; run fac; expect fac class pro
echo cpu >"$t/fac/etc/devuz/llm-accel"; run fac; expect fac accel cpu
printf '{"class":"mega"}\n' >"$t/fac/etc/devuz/factory.json"; rm -f "$t/fac/etc/devuz/box-class"; run fac
expect fac class lite; expect fac source hardware; grep -q 'неизвестный класс' "$t/fac/out" || bad "чужой класс без сообщения"
[ "$fail" = 0 ] && ok "factory.json главнее /etc/devuz/box-class и железа, чужой класс — по железу, llm-accel=cpu выключает видеоядро"

# llm-accel: ровно одна служба модели.
acc() { DEVUZ_RUN=$t/$1/run DEVUZ_DEV=$t/$1/dev DEVUZ_ACCEL_WAIT=1 "$la" "$2" >"$t/$1/acc.out" 2>&1; }
acc vm cpu && ! acc vm vulkan && ok "ВМ: стартует devuz-svc-llm, devuz-svc-llm-vulkan пропущена" || bad "llm-accel в ВМ"
ln -s /dev/null "$t/pro/dev/dri/devuz-amd-render"
acc pro vulkan && ! acc pro cpu && ok "Про с узлом рендера: стартует devuz-svc-llm-vulkan" || bad "llm-accel на Про"
rm "$t/pro/dev/dri/devuz-amd-render"
if acc pro cpu && grep -q 'запасной путь' "$t/pro/acc.out" && ! acc pro vulkan; then ok "Про без узла рендера (amdgpu не поднялся) — запасной путь: процессор"
else bad "запасной путь: $(cat "$t/pro/acc.out")"; fi
exit "$fail"
