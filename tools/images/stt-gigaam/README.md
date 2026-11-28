# Служба речи GigaAM (`devuz-svc-stt-gigaam`)

Второй движок распознавания речи коробки — GigaAM Multilingual v2 (MIT,
[ai-sage/GigaAM-Multilingual-v2](https://huggingface.co/ai-sage/GigaAM-Multilingual-v2),
ветка `rnnt`, коммит `c21483b5e185ff32f6fb2e2c801f92f4e7fbfee8`). Одна модель
понимает русский и узбекский, язык можно не подсказывать (`auto`), на
процессоре успевает за звонком. Зачем — `docs/stt-uz-results.md`.

whisper.cpp (`devuz-svc-stt`, `tools/images/stt`) остаётся. Какой движок
работает, решают данные, а не пересборка: модель в `/etc/devuz/stt-model` и
строка `format:` её подписанного манифеста.

| `format:` | Служба | Что в каталоге модели |
|---|---|---|
| `ggml` (или строки нет) | `devuz-svc-stt` (whisper.cpp) | файл весов `.bin` |
| `onnx-gigaam` | `devuz-svc-stt-gigaam` | `config.json`, `encoder.onnx`, `encoder.data`, `advance.onnx`, `tokens.json` |

## Как устроено

- **Образ** (`Dockerfile`): закреплённая основа Debian 13, numpy и
  opus-tools/flac/mpg123 из Debian, onnxruntime 1.32 (MIT) — колесо с PyPI,
  закреплённое версией и sha256 и просто распакованное (без pip). Свой код —
  `engine.py` и `server.py`. Ни torch, ни кода авторов модели, ни загрузок во
  время работы. Собирается и подписывается в Actions, как остальные образы
  служб (`build.yml`, «Образы служб — в /usr»), лежит в `/usr`.
- **Почему не onnxruntime из Debian:** пакет 1.21 держит в памяти и веса
  float16, и развёрнутые float32 — 6,4 ГБ против 3,1 ГБ у 1.32 на той же
  модели (замер 28.11) — и пишет в журнал сотни строк «Schema error».
- **Сервер** (`server.py`): тот же HTTP, что у whisper-server, поэтому
  «Ядру» разница не видна. Слушает только сокет `/run/stt/stt.sock` (0600) —
  в коробке это `/run/devuz/stt/stt.sock`, тот же, что у whisper; сети у
  контейнера нет (`Network=none`), ключа у сервера нет.
  - `GET /health` — 200, когда модель загружена (сокет появляется после);
  - `POST /inference` — multipart, как шлёт «Ядро»: `file`, `language`
    (`ru`, `uz`, `en`… или `auto`). Ответ — как `verbose_json`: `text`,
    `language` (при `auto` — `null`: GigaAM язык не называет), `duration`,
    `segments`.
  - Записи — WAV, OGG/Opus (голосовые Telegram и WhatsApp, через `opusdec`),
    FLAC, MP3; m4a — нет (как у whisper).
  - Распознаёт по одной записи за раз (очередь — в «Ядре»), проверка
    здоровья отвечает и во время работы. Текст записей в журнал не пишется.
  - onnxruntime 1.32 при запуске пишет строку «Failed to persist telemetry
    device ID» — безвредно: телеметрию сервер выключает, сети у контейнера
    всё равно нет.
- **Распознавание** (`engine.py`, только numpy и onnxruntime): то, что авторы
  делают на torch вокруг графов, повторено, а не скопировано (их код —
  `modeling_gigaam.py` того же коммита, MIT):
  - лог-мел признаки как `torchaudio.transforms.MelSpectrogram` (16 кГц,
    окно 320, шаг 160, 64 мел, HTK, `center=False`), `log(clamp(1e-9, 1e9))`;
  - частота записи → 16 кГц окном-синком (Кайзер), стерео → моно;
  - кодировщик (`encoder.onnx`) и жадное декодирование RNN-T обеих голов
    (`advance.onnx`, цикл внутри графа); текст — голова `e2e` (с пунктуацией
    и цифрами), куски SentencePiece собираются по `tokens.json`;
  - вектор языка: слот 0 — `auto`, дальше языки по порядку из `config.json`;
  - запись длиннее 25 с режется по самому тихому месту между 12 и 25 с:
    модель учили на кусках до 30 с, внимание у неё на всю запись.

## Модель

Готовит задача `gigaam-model` в `build.yml` (`tools/stt-gigaam-model/export.py`):

1. качает файлы ветки `rnnt` по закреплённому коммиту и сверяет sha256
   (`tools/stt-gigaam-model/source.sha256`);
2. грузит модель кодом авторов (`trust_remote_code`) — только в этой задаче:
   без секретов, право только на чтение;
3. экспорт авторов в ONNX (полный контекст); веса кодировщика хранятся
   float16 с узлом `Cast` в float32 — у авторов они и есть float16, так что
   без потерь, а файл 1,6 ГБ вместо 3,1 ГБ (onnxruntime сворачивает `Cast`
   при загрузке, считается всё во float32);
4. **сверка**: наш `engine.py` на onnxruntime против torch авторов на фразах
   теста речи (ru, uz; языки auto, ru, uz) — признаки до 1e-2, текст —
   буква в букву. Не совпало — задача красная.

Результат — в кэше Actions (ключ — отпечаток `export.py`, `engine.py` и
`source.sha256`); задача `build` берёт его, пишет манифест
(`format: onnx-gigaam`, `license: MIT`, `release`, sha256 файлов) и
подписывает тестовым ключом моделей. В репозиторий веса не кладутся; в
`/usr` модель (1,6 ГБ) не влезает — на коробку её привезёт обновление
моделей (`models-install --stt <каталог> <имя>`).

Боевая модель — тот же экспорт, подписанный боевым ключом моделей (когда он
будет, неделя 8).

## Цифры (28.11, 4 ядра, только процессор)

- загрузка модели — 3–6 с; память службы — ~3,5 ГБ;
- фраза 5 с — ~0,55 с (≈9 раз быстрее реального времени), запись 31 с —
  3,3 с;
- точность на живой речи — `docs/stt-uz-results.md` (там torch; ONNX даёт
  тот же текст — сверка выше).

## Включить на коробке

```sh
models-install --stt /путь/к/gigaam-v2 gigaam-v2   # подпись, хеши, номер выпуска
echo gigaam-v2 > /etc/devuz/stt-model
systemctl stop devuz-svc-stt                       # если работал whisper
systemctl start devuz-svc-stt-gigaam
```

Обратно на whisper — имя модели whisper в `/etc/devuz/stt-model`, стоп
`devuz-svc-stt-gigaam`, старт `devuz-svc-stt`. При загрузке коробки
стартуют обе службы, и ненужная пропускается сама (`ExecCondition=` →
`/usr/lib/devuz/stt-engine`).

## Проверки

- `tests/stt-gigaam-test.py` — на раннере без модели (numpy): WAV разных
  видов, частоты, признаки против прямого ДПФ, нарезка, словарь, сервер на
  сокете с подставным движком, тело запроса ровно как у «Ядра».
- `tests/models-safe.sh` — выбор движка по `format:`, отказы.
- `build.yml`: сверка с torch (задача `gigaam-model`), подписанный образ с
  моделью на раннере, тест в ВМ (`stt-gigaam-test`: скачать модель, выбор
  движка, только сокет, фразы через «Ядро», `box.json`).
