#!/usr/bin/env python3
# SPDX-License-Identifier: LGPL-2.1-or-later
"""Готовит модель GigaAM Multilingual v2 (MIT) для коробки: ONNX без torch.

Запускается только в отдельной задаче Actions без секретов и прав записи:
модель грузится с кодом её авторов (modeling_gigaam.py, trust_remote_code),
файлы закреплены коммитом репозитория модели и sha256 (проверяет workflow
до запуска). В коробку код авторов не попадает — только графы ONNX,
словарь и наш config.json; служба (tools/images/stt-gigaam) работает без
torch и без кода авторов.

Использование: export.py SRC OUT [ФРАЗЫ...]
  SRC    — каталог со скачанными файлами модели (ветка rnnt);
  OUT    — куда положить модель: config.json, encoder.onnx, encoder.data,
           advance.onnx, tokens.json (MANIFEST и подпись делает сборка);
  ФРАЗЫ  — записи для сверки «файл:язык»: признаки и текст нашего кода
           (engine.py, onnxruntime) против torch авторов на языках auto, ru,
           uz. Расхождение — ошибка; пустой текст на языке фразы — ошибка.
"""
import json
import random
import sys
import tempfile
import time
import wave
from pathlib import Path

import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper
import torch
from sentencepiece import SentencePieceProcessor
from transformers import AutoModel

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "images" / "stt-gigaam"))
import engine  # noqa: E402  (наш код службы — его и сверяем)

SOURCE = "ai-sage/GigaAM-Multilingual-v2@c21483b5e185ff32f6fb2e2c801f92f4e7fbfee8"


def fail(msg):
    print(f"::error::{msg}", flush=True)
    sys.exit(1)


def tokens_json(sp_path, out):
    sp = SentencePieceProcessor()
    sp.load(str(sp_path))
    pieces, kinds = [], []
    for i in range(len(sp)):
        pieces.append(sp.IdToPiece(i))
        kinds.append("c" if sp.IsControl(i) else "u" if sp.IsUnknown(i) else "b" if sp.IsByte(i) else "n")
    out.write_text(json.dumps({"pieces": pieces, "kinds": "".join(kinds)}, ensure_ascii=False), encoding="utf-8")
    # Наш разбор кусков = sentencepiece: на случайных последовательностях.
    tok, rnd = engine.Tokens(pieces, "".join(kinds)), random.Random(7)
    normal = [i for i, k in enumerate(kinds) if k == "n"]
    for _ in range(2000):
        ids = [rnd.choice(normal) for _ in range(rnd.randint(1, 40))]
        if tok.decode(ids) != sp.decode(ids).strip():
            fail(f"словарь: наш текст «{tok.decode(ids)}» ≠ sentencepiece «{sp.decode(ids)}»")
    return sp, tok


def to_half_storage(m, min_size=4096):
    """У авторов веса хранятся в float16, экспорт пишет float32 — файл вдвое
    больше (3,1 ГБ вместо 1,6). Каждый большой тензор, который float16
    представляет без потерь, кладём float16 и ставим узел Cast в float32:
    считается всё так же в float32 (onnxruntime сворачивает Cast при
    загрузке), а на диске и в подписи — 1,6 ГБ. Без потерь — проверяется."""
    g = m.graph
    inputs = {i.name for i in g.input}
    keep, casts = [], []
    for t in g.initializer:
        if t.data_type != TensorProto.FLOAT or t.name in inputs or int(np.prod(t.dims)) < min_size:
            keep.append(t)
            continue
        a = numpy_helper.to_array(t)
        h = a.astype(np.float16)
        if not np.array_equal(h.astype(np.float32), a):
            keep.append(t)
            continue
        keep.append(numpy_helper.from_array(h, t.name + "__f16"))
        casts.append(helper.make_node("Cast", [t.name + "__f16"], [t.name], to=TensorProto.FLOAT, name=t.name + "__cast"))
    del g.initializer[:]
    g.initializer.extend(keep)
    nodes = list(g.node)
    del g.node[:]
    g.node.extend(casts + nodes)
    return len(casts)


def write_wav16(path, x):
    with wave.open(str(path), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(engine.SR)
        w.writeframes((np.clip(x, -1, 1 - 1 / 32768) * 32768).astype("<i2").tobytes())


def main():
    src, out = Path(sys.argv[1]), Path(sys.argv[2])
    phrases = [(Path(a.rsplit(":", 1)[0]), a.rsplit(":", 1)[1]) for a in sys.argv[3:]]
    out.mkdir(parents=True, exist_ok=True)
    model = AutoModel.from_pretrained(str(src), trust_remote_code=True, language="auto", device="cpu").eval()
    cfg = model.model.cfg
    pre = cfg.preprocessor
    want = dict(sample_rate=16000, features=64, n_fft=320, win_length=320, hop_length=160, center=False, mel_scale="htk", mel_norm=None)
    have = {k: pre.get(k) for k in want}
    if have != want:
        fail(f"признаки у модели не те, что умеет engine.py: {have}")
    heads = list(model.model.heads)
    lc = cfg.language_conditioning
    blank = {n: h.decoder.blank_id for n, h in model.model.heads.items()}

    with tempfile.TemporaryDirectory() as tmp:
        model.to_onnx(tmp)
        name = cfg.model_name
        enc = onnx.load(f"{tmp}/{name}_encoder.onnx", load_external_data=True)
        half = to_half_storage(enc)
        print(f"веса кодировщика хранятся в float16: {half} тензоров (без потерь — у авторов они float16)", flush=True)
        onnx.save(enc, str(out / "encoder.onnx"), save_as_external_data=True, all_tensors_to_one_file=True,
                  location="encoder.data", size_threshold=1024)
        del enc
        adv = onnx.load(f"{tmp}/{name}_advance.onnx", load_external_data=True)
        onnx.save(adv, str(out / "advance.onnx"))
        del adv
        print("ONNX:", sorted(p.name for p in Path(tmp).iterdir()), flush=True)

    sp, tok = tokens_json(src / Path(cfg.decodings["e2e"].model_path).name, out / "tokens.json")
    if blank["e2e"] != len(sp):
        fail(f"blank головы e2e {blank['e2e']}, а в словаре {len(sp)} кусков")
    conf = {
        "format": "onnx-gigaam", "source": SOURCE,
        "sample_rate": 16000, "n_fft": 320, "win_length": 320, "hop_length": 160, "n_mels": 64,
        "languages": list(lc.languages), "num_slots": int(lc.num_slots),
        "heads": heads, "head": "e2e", "max_segment_s": 25,
        "encoder": "encoder.onnx", "advance": "advance.onnx", "tokens": "tokens.json",
    }
    (out / "config.json").write_text(json.dumps(conf, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    for f in out.iterdir():
        f.chmod(0o644)

    # Сверка нашего кода службы с torch авторов на тех же отсчётах.
    t0 = time.time()
    eng = engine.Engine(str(out), threads=4)
    print(f"модель в onnxruntime загружена за {time.time() - t0:.1f} с", flush=True)
    report = []
    with tempfile.TemporaryDirectory() as tmp:
        for p, plang in phrases:
            x = engine.decode_audio(p.read_bytes())
            mine = eng.feat(x)
            with torch.inference_mode():
                ref = model.model.preprocessor(torch.from_numpy(x)[None], torch.tensor([len(x)]))[0][0].numpy()
            if ref.shape != mine.shape:
                fail(f"{p.name}: признаки {mine.shape}, у torch {ref.shape}")
            d = float(np.abs(ref - mine).max())
            if d > 1e-2:
                fail(f"{p.name}: признаки расходятся с torch на {d:.4f}")
            w16 = Path(tmp) / (p.stem + ".16k.wav")
            write_wav16(w16, x)
            x16 = engine.decode_audio(w16.read_bytes())  # те же отсчёты, что увидит torch через ffmpeg
            for lang in ("auto", "ru", "uz"):
                with torch.inference_mode():
                    want_t = model.transcribe(str(w16), language=lang)["e2e"].text.strip()
                t0 = time.time()
                got = eng.text(x16, lang)
                ms = round((time.time() - t0) * 1000)
                print(f"{p.name} [{lang}] torch: «{want_t}» | onnx: «{got}» | признаки ±{d:.5f} | {ms} мс на {len(x16) / engine.SR:.1f} с", flush=True)
                report.append({"file": p.name, "language": lang, "torch": want_t, "onnx": got, "feat_max_diff": d})
                if got != want_t:
                    fail(f"{p.name} [{lang}]: ONNX «{got}» ≠ torch «{want_t}»")
            if not eng.text(x16, plang):
                fail(f"{p.name}: пустой текст на языке {plang}")
    (out.parent / "export-report.json").write_text(json.dumps(report, ensure_ascii=False, indent=1), encoding="utf-8")
    print("сверка с torch: ок", flush=True)


if __name__ == "__main__":
    main()
