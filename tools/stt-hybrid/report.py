#!/usr/bin/env python3
# SPDX-License-Identifier: LGPL-2.1-or-later
"""Таблица замера гибрида (Markdown): WER/CER по наборам и что решило
правило языка. Использование: report.py RES_DIR ROUTE_JSON > hybrid.md"""
import json, sys
from pathlib import Path

SETS = [("fleurs-uz", "Узбекский, чтение"), ("podcast", "Ташкентская речь, рус+узб"),
        ("podcast-tel", "То же через телефон"), ("fleurs-ru", "Русский, чтение")]
ORDER = ["gigaam-auto", "gigaam-uz", "rubai-uz", "hybrid-gigaam-uz", "hybrid-rubai", "oracle-rubai"]


def main():
    res = {json.load(open(p))["model"]: json.load(open(p)) for p in Path(sys.argv[1]).glob("*.json")}
    route = json.load(open(sys.argv[2]))
    print("# Гибрид двух моделей речи по языку фразы\n")
    print("WER, % (в скобках CER), меньше — лучше.\n")
    print("| Вариант | " + " | ".join(t for _, t in SETS) + " |")
    print("|---|" + "---|" * len(SETS))
    for m in sorted(res, key=lambda m: ORDER.index(m) if m in ORDER else 99):
        r = res[m]
        cells = [f"{r['sets'][k]['wer']} ({r['sets'][k]['cer']})" + (f", пропусков {r['sets'][k]['missing']}" if r['sets'][k]['missing'] else "")
                 if k in r["sets"] else "—" for k, _ in SETS]
        print(f"| {r.get('label', m)} | " + " | ".join(cells) + " |")
    print("\nЧто решило правило языка по ответу GigaAM (auto):\n")
    print("| Набор | Фраз | русских | узбекских | смешанных | пустых |")
    print("|---|---|---|---|---|---|")
    for k, t in SETS:
        s = route.get(k)
        if s:
            print(f"| {t} | {s['n']} | {s['ru']} | {s['uz']} | {s['mixed']} | {s['unknown']} |")


if __name__ == "__main__":
    main()
