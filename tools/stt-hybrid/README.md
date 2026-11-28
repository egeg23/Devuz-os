# Замер гибрида двух моделей речи

Русское — GigaAM Multilingual v2, узбекское и смешанное — rubaistt v2 medium
(whisper.cpp той же версии, что в коробке). Язык решает код по тексту
GigaAM: `mkosi.extra/usr/lib/devuz/core/stt-lang.js` — тот же файл, что в
«Ядре», `route.js` подключает его, а не копию.

Запуск — Actions → `stt-hybrid` (сам идёт на пуш ветки, которая меняет эту
папку, задачу или правило языка). Записи — те же, что у `stt-uz`
(`tools/stt-bench/prepare.py`). Тексты моделей по каждой фразе — артефакты
`hybrid-run-*` и кэш Actions: правка правила языка пересчитывает только
гибрид (минуты), а не модели (час). Итог — таблица в итоге задачи и
артефакт `hybrid-results`; выводы — `docs/stt-uz-results.md`.

| Файл | Что |
|---|---|
| `models.lock` | версии моделей и whisper.cpp; его отпечаток — ключ кэша текстов |
| `gigaam_run.py` | GigaAM с языком auto или uz (код авторов — только в Actions) |
| `route.js` | гибрид по готовым текстам: hybrid-rubai (как в коробке), hybrid-gigaam-uz, потолок |
| `report.py` | таблица WER и что решило правило |
