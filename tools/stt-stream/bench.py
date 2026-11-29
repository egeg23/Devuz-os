#!/usr/bin/env python3
# SPDX-License-Identifier: LGPL-2.1-or-later
"""Замер живого потока службы речи: тот же код, что в коробке
(tools/images/stt-gigaam: engine.py, vad.py, stream.py), та же модель ONNX
(задача gigaam-model), те же записи, что stt-uz (tools/stt-bench/prepare.py).

На каждую фразу набора:
  * full   — запись целиком (как /inference): текст для сравнения;
  * stream — псевдопоток в «реальном времени»: 0,5 с тишины, фраза, 1,2 с
    тишины кусками по 0,1 с; телефонный набор — на 8 кГц, как отдаёт АТС.
    Часы — виртуальные: кусок приходит в свой момент звука, распознавание
    сдвигает часы на настоящее время счёта (4 ядра машины GitHub). Так видно,
    успевает ли поток за речью и какая у суфлёра задержка:
      first — от начала речи (где её услышал детектор) до первого
              промежуточного текста;
      final — от конца речи до окончательного текста фразы.
Пишет RUN/<вариант>/<набор>/<id>.txt и <набор>.time (как run.sh — для
score.py) и RUN/latency.json.
Использование: bench.py DATA MODEL_DIR VAD_ONNX RUN
"""
import json, sys, time
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "images" / "stt-gigaam"))
import engine, stream, vad  # noqa: E402

PACKET = 0.1


def server_like_full(eng, det, x):
    """Как Server.transcribe: куски по паузам детектора (фразы и так короче 25 с)."""
    cuts = vad.split_by_vad(vad.speech_probs(det, x), len(x), det.window, engine.SR, eng.max_s, min(12.0, eng.max_s / 2))
    return " ".join(t for a, b in cuts if (t := eng.text(x[a:b], "auto")))


def live(eng, vad_path, x, sr):
    rnd = np.random.default_rng(len(x))
    pad = lambda s: (rnd.standard_normal(int(s * sr)) * 1e-3).astype(np.float32)
    y = x if sr == engine.SR else engine.resample(x, engine.SR, sr)
    y = np.concatenate([pad(0.5), y, pad(1.2)])
    ses = stream.Session(lambda z: eng.text(z, "auto"), vad.Silero(vad_path, sr), sr=sr, resample=engine.resample)
    clock, out, first, onset = 0.0, [], {}, {}
    step = int(PACKET * sr)
    for i in range(0, len(y), step):
        clock = max(clock, (i + step) / sr)  # кусок пришёл
        t0 = time.perf_counter()
        evs = ses.feed(y[i:i + step])
        clock += time.perf_counter() - t0
        for e in evs:
            if e["type"] == "partial" and e["id"] not in first:
                first[e["id"]] = clock - ses.onset / sr
            if e["type"] == "final":
                out.append({"text": e["text"], "final": clock - e["end"], "id": e["id"]})
    t0 = time.perf_counter()
    for e in ses.flush():
        out.append({"text": e["text"], "final": clock + time.perf_counter() - t0 - e["end"], "id": e["id"]})
    text = " ".join(o["text"] for o in out)
    return text, [o["final"] for o in out], [first[o["id"]] for o in out if o["id"] in first], ses.busy_s, len(y) / sr


def main():
    data, model, vad_path, run = Path(sys.argv[1]), sys.argv[2], sys.argv[3], Path(sys.argv[4])
    eng = engine.Engine(model, 4)
    det = vad.Silero(vad_path, engine.SR)
    sets = {}
    for line in open(data / "manifest.jsonl", encoding="utf-8"):
        r = json.loads(line)
        sets.setdefault(r["set"], []).append(r)
    lat = {}
    for name, rows in sets.items():
        sr = 8000 if name.endswith("-tel") else engine.SR
        for v in ("full", "stream"):
            (run / v / name).mkdir(parents=True, exist_ok=True)
        tf = ts = 0.0
        L = lat[name] = {"final": [], "first": [], "busy": 0.0, "audio": 0.0, "phrases": 0, "rate": sr}
        for r in rows:
            x = engine.decode_audio((data / r["wav"]).read_bytes())
            t0 = time.perf_counter()
            full = server_like_full(eng, det, x)
            tf += time.perf_counter() - t0
            t0 = time.perf_counter()
            text, fin, first, busy, dur = live(eng, vad_path, x, sr)
            ts += time.perf_counter() - t0
            (run / "full" / name / f"{r['id']}.txt").write_text(full, encoding="utf-8")
            (run / "stream" / name / f"{r['id']}.txt").write_text(text, encoding="utf-8")
            L["final"] += fin
            L["first"] += first
            L["busy"] += busy
            L["audio"] += dur
            L["phrases"] += len(fin)
        (run / "full" / f"{name}.time").write_text(str(round(tf, 1)))
        (run / "stream" / f"{name}.time").write_text(str(round(ts, 1)))
        q = lambda a, p: round(float(np.percentile(a, p)), 2) if a else None
        print(f"{name}: фраз {L['phrases']}, final p50 {q(L['final'], 50)} p90 {q(L['final'], 90)}, "
              f"first p50 {q(L['first'], 50)} p90 {q(L['first'], 90)}, счёт/звук {L['busy'] / L['audio']:.2f}", flush=True)
    (run / "latency.json").write_text(json.dumps(lat))


if __name__ == "__main__":
    main()
