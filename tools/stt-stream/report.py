#!/usr/bin/env python3
# SPDX-License-Identifier: LGPL-2.1-or-later
"""Таблица замера живого потока (Markdown): WER запись целиком против потока
и задержки суфлёра. Использование: report.py RES_DIR LATENCY_JSON > stream.md"""
import json, sys
from pathlib import Path

import numpy as np

SETS = [("fleurs-uz", "Узбекский, чтение"), ("podcast", "Ташкентская речь, рус+узб"),
        ("podcast-tel", "То же через телефон (8 кГц)"), ("fleurs-ru", "Русский, чтение")]


def main():
    res = {json.load(open(p))["model"]: json.load(open(p)) for p in Path(sys.argv[1]).glob("*.json")}
    lat = json.load(open(sys.argv[2]))
    print("# Живой поток службы речи (псевдопоток + Silero VAD) против записи целиком\n")
    print("WER, % (в скобках CER), меньше — лучше. Модель — та же ONNX, что в коробке, язык auto.\n")
    print("| Вариант | " + " | ".join(t for _, t in SETS) + " |")
    print("|---|" + "---|" * len(SETS))
    for m, label in (("full", "Запись целиком (/inference)"), ("stream", "Поток: окончательные фразы")):
        r = res.get(m)
        if not r:
            continue
        cells = [f"{r['sets'][k]['wer']} ({r['sets'][k]['cer']})" if k in r["sets"] else "—" for k, _ in SETS]
        print(f"| {label} | " + " | ".join(cells) + " |")
    q = lambda a, p: f"{np.percentile(a, p):.2f}" if a else "—"
    print("\nЗадержка суфлёра, секунды (медиана / 90% фраз), 4 ядра машины GitHub, один поток:\n")
    print("| Набор | Фраз | От начала речи до первого промежуточного | От конца речи до окончательного | Счёт / длительность звука |")
    print("|---|---|---|---|---|")
    for k, t in SETS:
        L = lat.get(k)
        if L:
            print(f"| {t} | {L['phrases']} | {q(L['first'], 50)} / {q(L['first'], 90)} | {q(L['final'], 50)} / {q(L['final'], 90)} | {L['busy'] / L['audio']:.2f} |")


if __name__ == "__main__":
    main()
