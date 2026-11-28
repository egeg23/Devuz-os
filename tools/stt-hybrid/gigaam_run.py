#!/usr/bin/env python3
# SPDX-License-Identifier: LGPL-2.1-or-later
"""GigaAM Multilingual v2 на записях замера — с выбранным языком (auto или uz):
для гибрида нужны оба ответа на каждую фразу. Это tools/stt-gigaam/gigaam.py
(запись целиком) с параметром языка; отдельный файл — чтобы правка не
запускала 5-часовой замер stt-uz-gigaam.

Модель грузится вместе с кодом её авторов (trust_remote_code): только в
задаче Actions без секретов и прав записи, версия закреплена коммитом.

Использование: gigaam_run.py DATA RUN auto|uz
Пишет RUN/<набор>/<id>.txt и RUN/<набор>.time, как tools/stt-bench/run.sh.
"""
import json, os, sys, time
from pathlib import Path

import torch
from transformers import AutoModel

REPO = os.environ.get("GIGAAM_REPO", "ai-sage/GigaAM-Multilingual-v2")
REV = os.environ.get("GIGAAM_REV", "c21483b5e185ff32f6fb2e2c801f92f4e7fbfee8")


def main():
    data, run, lang = Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3]
    model = AutoModel.from_pretrained(REPO, revision=REV, trust_remote_code=True,
                                      language=lang, device="cpu").eval()
    sets = {}
    for line in open(data / "manifest.jsonl", encoding="utf-8"):
        r = json.loads(line)
        sets.setdefault(r["set"], []).append(r)
    for name, rows in sets.items():
        (run / name).mkdir(parents=True, exist_ok=True)
        start, failed = time.time(), 0
        for r in rows:
            try:
                with torch.inference_mode():
                    text = model.transcribe(str(data / r["wav"]))["e2e"].text
            except Exception as e:  # одна запись не должна ронять весь прогон
                failed += 1
                if failed <= 3:
                    print(f"::warning::{name}/{r['id']}: {type(e).__name__}: {e}", flush=True)
                continue
            (run / name / f"{r['id']}.txt").write_text(text, encoding="utf-8")
        (run / f"{name}.time").write_text(str(round(time.time() - start, 1)))
        print(f"{name} ({lang}): {len(rows) - failed} из {len(rows)} за {time.time() - start:.0f} с", flush=True)
        if failed == len(rows):
            raise SystemExit(f"{name}: не распознано ни одной записи")


if __name__ == "__main__":
    main()
