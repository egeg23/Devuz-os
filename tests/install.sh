#!/bin/bash
# SPDX-License-Identifier: LGPL-2.1-or-later
# Установщик devuz-install на раннере: настоящие блочные устройства (loop),
# маленький «образ» с разделом EFI, ключ подписи — на лету (закрытый живёт
# только в этом каталоге и удаляется). Проверяется:
#  - проверка железа идёт первой: FAIL — стоп, отчёт лежит;
#  - чужая подпись, испорченный образ, не тот диск, неверное подтверждение —
#    ничего не пишется;
#  - верный образ пишется, читается назад и сверяется; на раздел EFI ложится
#    заводская запись, которую потом возьмёт devuz-box-id.
# Нужен root (losetup, mount): запускать через sudo.
set -euo pipefail
cd "$(dirname "$0")/.."
inst=$PWD/mkosi.extra/usr/bin/devuz-install
t=$(mktemp -d); loops=()
cleanup() { for l in "${loops[@]}"; do losetup -d "$l" 2>/dev/null || true; done; rm -rf "$t"; }
trap cleanup EXIT
fail=0
ok() { echo "INSTALL ok: $*"; }
bad() { echo "::error::devuz-install: $*"; fail=1; }

export GNUPGHOME=$t/gnupg; mkdir -m 700 "$GNUPGHOME"
gpg -q --batch --passphrase '' --quick-gen-key "DevUz test install <noreply@devuz.invalid>" ed25519 sign 1d 2>/dev/null
gpg -q --export >"$t/pub.gpg"
G2=$t/gnupg2; mkdir -m 700 "$G2"
GNUPGHOME=$G2 gpg -q --batch --passphrase '' --quick-gen-key "Чужой <x@devuz.invalid>" ed25519 sign 1d 2>/dev/null

# «Образ»: 48 МБ, GPT, раздел EFI (vfat) — как у настоящего, только меньше.
raw=$t/devuz_2026.12.03.1.raw
truncate -s 48M "$raw"
printf 'label: gpt\nsize=32M, type=C12A7328-F81F-11D2-BA4B-00A0C93EC93B, name=esp\n' | sfdisk -q "$raw"
# Раздел EFI начинается с 1 МиБ (sfdisk по умолчанию) — форматируем его через
# loop со сдвигом: так не нужны узлы разделов от udev.
l=$(losetup -f --show --offset 1048576 --sizelimit $((32 * 1048576)) "$raw"); loops+=("$l")
mkfs.vfat -I -n DEVUZESP "$l" >/dev/null
losetup -d "$l"; loops=()
echo "DevUz test payload" | dd of="$raw" bs=1 seek=$((40 * 1048576)) conv=notrunc status=none
img=$t/img; mkdir "$img"
zstd -q -19 "$raw" -o "$img/devuz_2026.12.03.1.raw.zst"
(cd "$img" && sha256sum devuz_2026.12.03.1.raw.zst >SHA256SUMS && gpg -q --batch --detach-sign --output SHA256SUMS.gpg SHA256SUMS)

# Диск коробки — 96 МБ (больше образа, как настоящий NVMe).
truncate -s 96M "$t/disk"; d=$(losetup -Pf --show "$t/disk"); loops+=("$d"); dn=${d#/dev/}
export DEVUZ_INSTALL_KEYRING=$t/pub.gpg DEVUZ_INSTALL_DISKS="$dn"
written() { [ "$(head -c 16 "$d" | od -An -tx1 | tr -d ' \n')" != 00000000000000000000000000000000 ]; }

# Проверка железа нашла FAIL — стоп, отчёт есть.
printf '#!/bin/sh\necho "{\\"summary\\":{\\"fail\\":1}}" >"$2"; exit 1\n' >"$t/hw-fail"; chmod 755 "$t/hw-fail"
if DEVUZ_HW_CHECK=$t/hw-fail "$inst" --image "$img" --disk "$d" --confirm "$dn" --serial DX0042 --report-dir "$t/rep" >"$t/out" 2>&1; then bad "записал при FAIL проверки железа"
elif ls "$t/rep"/hw-report-DX0042-*.json >/dev/null 2>&1 && ! written; then ok "проверка железа первой: FAIL — стоп, отчёт $(ls "$t/rep")"
else bad "FAIL железа: $(cat "$t/out")"; fi

# Чужая подпись.
mkdir "$t/img2"; cp "$img"/* "$t/img2/"
(cd "$t/img2" && GNUPGHOME=$G2 gpg -q --batch --yes --detach-sign --output SHA256SUMS.gpg SHA256SUMS)
"$inst" --image "$t/img2" --disk "$d" --confirm "$dn" --skip-hw-check >"$t/out" 2>&1 && bad "принял чужую подпись" \
    || { grep -q 'подпись SHA256SUMS не сошлась' "$t/out" && ! written && ok "чужая подпись — отказ, диск не тронут" || bad "чужая подпись: $(cat "$t/out")"; }

# Испорченный образ (подпись верна, sha256 — нет).
rm -rf "$t/img2"; mkdir "$t/img2"; cp "$img"/* "$t/img2/"
printf 'X' | dd of="$t/img2/devuz_2026.12.03.1.raw.zst" bs=1 seek=100 conv=notrunc status=none
"$inst" --image "$t/img2" --disk "$d" --confirm "$dn" --skip-hw-check >"$t/out" 2>&1 && bad "принял испорченный образ" \
    || { grep -q 'sha256 .* не сошёлся' "$t/out" && ! written && ok "испорченный образ — отказ" || bad "испорченный: $(cat "$t/out")"; }

# Не тот диск и неверное подтверждение.
DEVUZ_INSTALL_DISKS=nvme9n9 "$inst" --image "$img" --disk "$d" --confirm "$dn" --skip-hw-check >"$t/out" 2>&1 && bad "записал на диск не из списка"
"$inst" --image "$img" --disk "$d" --confirm nvme0n1 --skip-hw-check >"$t/out2" 2>&1 && bad "записал без верного подтверждения"
! written && grep -q 'не совпало' "$t/out2" && ok "диск не из списка и неверное подтверждение — ничего не пишется"

# Верная запись.
if "$inst" --image "$img" --disk "$d" --confirm "$dn" --skip-hw-check --class pro --serial DX0042 --model "DevUz Box Pro" >"$t/out" 2>&1 &&
   grep -q 'записано и сверено' "$t/out"; then
    losetup -d "$d"; loops=(); d2=$(losetup -f --show --offset 1048576 --sizelimit $((32 * 1048576)) "$t/disk"); loops+=("$d2")
    mkdir "$t/m"; mount -o ro "$d2" "$t/m"
    fj=$(cat "$t/m/devuz/factory.json" 2>&1); umount "$t/m"
    pay=$(dd if="$t/disk" bs=1 skip=$((40 * 1048576)) count=18 status=none)
    if [ "$fj" = '{"class":"pro","serial":"DX0042","model":"DevUz Box Pro"}' ] && [ "$pay" = "DevUz test payload" ]; then
        ok "образ записан и сверен, на разделе EFI заводская запись: $fj"
    else bad "после записи: factory.json «$fj», данные «$pay»"; fi
else
    bad "верная запись не прошла: $(cat "$t/out")"
fi
exit "$fail"
