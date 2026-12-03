#!/bin/bash
# SPDX-License-Identifier: LGPL-2.1-or-later
# Имя коробки и заводская запись — на раннере, по поддельным /sys, /etc и
# разделу EFI (в ВМ серийного номера нет, а заводскую запись на ESP при
# тесте загрузки не положить):
#  - серийный из DMI → devuz-<серийный>; заглушка «To be filled by O.E.M.» и
#    пусто → devuz-<machine-id>;
#  - заводская запись с ESP переносится в /etc один раз, её серийный главнее
#    DMI; запись с чужим классом или с кавычками/командами — не берётся;
#  - имя, заданное владельцем, не трогается; name.env и id.json для служб.
set -euo pipefail
cd "$(dirname "$0")/.."
bi=mkosi.extra/usr/lib/devuz/box-id
t=$(mktemp -d); trap 'rm -rf "$t"' EXIT
fail=0
ok() { echo "BOX-ID ok: $*"; }
bad() { echo "::error::box-id: $*"; fail=1; }
mk() { # имя серийный-DMI
    local r=$t/$1; rm -rf "$r"; mkdir -p "$r/sys/class/dmi/id" "$r/etc" "$r/run" "$r/esp/devuz"
    printf '%s\n' "$2" >"$r/sys/class/dmi/id/product_serial"; echo "Box X1" >"$r/sys/class/dmi/id/product_name"
    echo 0123456789abcdef0123456789abcdef >"$r/etc/machine-id"; echo devuz >"$r/etc/hostname"
}
run() { local r=$t/$1; DEVUZ_SYSFS=$r/sys DEVUZ_ETC=$r/etc DEVUZ_RUN=$r/run DEVUZ_ESP=$r/esp DEVUZ_NOSET=1 "$bi" >"$r/out"; }
name() { cat "$t/$1/run/devuz/box/name"; }

mk dmi "MS1-2026-00417"; run dmi
[ "$(name dmi)" = devuz-ms1202600417 ] && [ "$(cat "$t/dmi/etc/hostname")" = devuz-ms1202600417 ] && grep -qx 'DEVUZ_NAME=devuz-ms1202600417' "$t/dmi/run/devuz/box/name.env" \
    && grep -q '"source":"dmi"' "$t/dmi/run/devuz/box/id.json" && ok "серийный из DMI → $(name dmi)" || bad "DMI: $(name dmi) $(cat "$t/dmi/out")"

mk oem "To be filled by O.E.M."; run oem
[ "$(name oem)" = devuz-01234567 ] && ok "заглушка в DMI → $(name oem) (machine-id)" || bad "заглушка: $(name oem)"

mk fac "MS1-DMI"
printf '{"class":"pro","serial":"DX-0042","model":"DevUz Box Pro"}\n' >"$t/fac/esp/devuz/factory.json"
run fac
[ "$(name fac)" = devuz-dx0042 ] && grep -q '"class":"pro"' "$t/fac/etc/devuz/factory.json" && grep -q '"source":"factory"' "$t/fac/run/devuz/box/id.json" \
    && ok "заводская запись с ESP перенесена, её серийный главнее DMI → $(name fac)" || bad "заводская: $(name fac) $(cat "$t/fac/out")"
# Правка на ESP после первой загрузки ничего не меняет.
printf '{"class":"jarvis","serial":"EVIL","model":"x"}\n' >"$t/fac/esp/devuz/factory.json"; run fac
grep -q '"class":"pro"' "$t/fac/etc/devuz/factory.json" && [ "$(name fac)" = devuz-dx0042 ] && ok "запись на ESP после переноса не читается" || bad "ESP перечитан"

for bad_rec in '{"class":"mega","serial":"A1"}' '{"class":"pro","serial":"A1$(reboot)"}' '{"class":"pro","serial":"A1","model":"x\";rm"}'; do
    mk badrec "SN-OK"; printf '%s\n' "$bad_rec" >"$t/badrec/esp/devuz/factory.json"; run badrec
    if [ ! -e "$t/badrec/etc/devuz/factory.json" ] && [ "$(name badrec)" = devuz-snok ] && grep -q 'не беру' "$t/badrec/out"; then :; else bad "запись «$bad_rec» принята"; fi
done
[ "$fail" = 0 ] && ok "заводская запись с чужим классом, командой или кавычкой не берётся"

mk own "SN-1"; echo reception-box >"$t/own/etc/hostname"; run own
[ "$(name own)" = reception-box ] && [ "$(cat "$t/own/etc/hostname")" = reception-box ] && ok "имя владельца не трогаем" || bad "имя владельца: $(name own)"
exit "$fail"
