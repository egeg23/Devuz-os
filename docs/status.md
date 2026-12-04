# Где мы сейчас (читать первым)

Короткая памятка для любой сессии: что уже сделано, какие решения приняты,
на какие грабли уже наступили. Обновляется после каждого шага. Подробности —
в отчётах недель (`docs/week-NN.md`) и планах (`docs/plans/`).

## Состояние

| Неделя | Что | Итог |
|---|---|---|
| 1 | Образ Debian 13 + mkosi v27.1, systemd-boot + UKI, `/usr` на erofs, тест загрузки в Actions | ✅ `docs/week-01.md` |
| 2 | Ядро из Release по `kernel.lock`, dm-verity, счёт загрузок, `systemd-sysupdate` A→B, тест отката | ✅ `docs/week-02.md` |
| 3 | Secure Boot, подписанные обновления, root при первой загрузке (LUKS2 + TPM), боевой образ без учётных данных | ✅ `docs/week-03.md` |
| 4 | Службы: Podman + quadlet с подписью контейнеров, сторож, PostgreSQL, Caddy, канал поддержки | ✅ `docs/week-04.md` |
| 5 | «Ядро» — шлюз моделей, API v1 с правами, модели с подписью, классы коробок | ✅ `docs/week-05.md` (шаги 5–6, облако и NVIDIA, отложены до бюджета и железа Джарвиса) |
| 6 | «Офис» v0: место под «Офис» в ОС, вход Anthropic в «Ядре», каркас «Офиса», ИИ-сотрудник, Telegram-бот, подписанный образ | ✅ `docs/week-06.md` (код «Офиса» — в закрытом репозитории; живое демо и боевой ключ — за владельцем) |
| 7 | Каналы Meta и чат на сайте, роли, вход кодом из бота, два шага | ✅ в закрытом репозитории «Офиса» (PR #7–#10) |
| 8 | Выход наружу (туннель Cloudflare), веб-приложение и push, копии данных, «Состояние» | ✅ `docs/week-08.md` (домен Cloudflare и хранилище S3 для облака DevUz — за владельцем) |
| 9 | Документы (КП, счёт, договор, акт, сверка), команды ИИ, память компании | ▶ решения владельца 04.11: наш образец + свой шаблон Word; PDF + Word; подпись и печать картинкой по кнопке человека; э-счета-фактуры — в неделю 10 с 1С |

## Передача (04.11) — с чего начать следующей сессии

- 04.12: модели обновляются (ветка `claude/qwen4-models`): llama.cpp b12030 → **b12995** (умеет Qwen4-35B-A3B, вышла 03.12, Apache-2.0); в манифесте модели необязательные `engine: bNNNN` (нужна сборка движка, на коробке — `/usr/share/devuz/llm-engine`, старее — отказ «обновите систему») и `classes:` (для каких классов одобрена). Политика обновлений и срок поддержки классов — `docs/plans/models.md`. Qwen4 — кандидат Лайт и вторая модель Про; выбор — замером на образце «Про», в Actions 35B не гоняем. Сервер обновлений моделей (скачивание) — ещё нет.
- 03.12: договор v7 — коробки в сети офиса (ветка `claude/office-peers-fw`): файрвол пропускает UDP 47100 (строка поиска «Офиса») только из частных сетей, проверка в `services-test`. Подключение кодом и отчёты за день — в «Офисе» (PR #65 там), через уже открытый 443 соседней коробки. Договор — `docs/plans/week-06.md`, «Договор v7».
- 03.12: подготовка к образцу «Про» (ветка `claude/hardware-prep`): модель на видеоядре AMD (свой образ llama.cpp с Vulkan (с 04.12 — b12995), `devuz-svc-llm-vulkan`, GTT), проверка железа `devuz-hw-check`, имя `devuz-<серийный>.local` и заводская запись, установщик `devuz-install` и `docs/factory.md`. Что смотреть на железе — `docs/factory.md`, раздел 5. Следующий шаг — загрузочная флешка установщика (профиль mkosi `installer`, там же, раздел 6).
- 01.12: договор v6.1 (ветка `claude/pbx-live-ext`): внутренний номер (`ext`, `exts`) в живых репликах и событии `live` — план набора кладёт метку `/run/devuz/pbx-live/<UUID>`, мост читает и удаляет; в ВМ — `LIVE_EXT_IN` (ответил 101) и `LIVE_EXT_INTERNAL` (101 → 102).
- 29.11: шаг 4 плана звонков — живой суфлёр (ветка `claude/stt-stream`): поток речи в службе GigaAM (псевдопоток + Silero VAD), вход `/v1/audio/stream` в «Ядре» (задача `stt-live`), мост АТС `devuz-svc-pbx-live` (ChanSpy + AudioSocket), договор v6. Дальше — экраны звонков и подсказки суфлёра в «Офисе».
- 28.11: телефония, шаг 1 (ветка `claude/telephony`): АТС `devuz-svc-pbx`, записи и расшифровка звонков, договор v5. Дальше по плану звонков — живой суфлёр (потоковое распознавание во время звонка) и экраны звонков в «Офисе».

- Неделя 8 закрыта (#51 туннель, #52 копии, #53 состояние; в «Офисе» — #11–#13). Неделя 9 идёт в закрытом репозитории «Офиса»: движок документов (#14) и экран «Документы» (#15). Со стороны ОС на неделе 9 пока ничего не нужно; для своего шаблона Word в PDF понадобится LibreOffice на Про и Дарис (Лайт — отдаём Word) — решение за владельцем.

- Неделя 6, часть ОС готова и в `main`: вход Anthropic в «Ядре» (#44), место под «Офис» (#45), роль и база «Офиса» в PostgreSQL (#46); обзор CodeRabbit всего кода разобран (#41, #42).
- Закрытый репозиторий «Офиса» — `egeg23/devuz_os_office` (подключён 03.11): свои правила и `docs/status.md`; начинка по версиям — там же, `docs/plans/contents.md`. **Ждём владельца:** боевой ключ подписи (кнопка там же, `docs/release.md`) и токен тестового Telegram-бота для живого демо.
- **Прототип «Офиса»** (одобрен владельцем: «за 5 минут понял, что к чему»): https://claude.ai/artifact/NNHoWRcAhAiv8YRNghVxDb — стиль эталона студии «DevUz OS» (`public/box/os-*.webp` в DevUZ-perfect-): стекло, полоса иконок слева, верхняя панель, сводка сначала, «Сообщения» в три колонки с подсказкой ИИ, RU/UZ/EN, демо-данные. Тема одна, тёмная (светлую — по слову владельца).
- **Отдельная сессия** «Панель студии: пересборка в стиле «DevUz Офис» (стекло)» переделывает панель студии `app/admin` в DevUZ-perfect- в том же стиле — это её работа, здесь не трогаем.
- Грабли: в Actions раз упало «No space left on device» при сборке второй версии образа (тест A→B) — повтор прошёл; если повторится, освобождать место на раннере.

## Как устроено (одной строкой каждое)

- Копии данных: `devuz-backup` (Restic 0.18 из Debian 13), каждую ночь в 03:10 (`devuz-backup.timer`, разброс 30 мин, пропущенная — при включении). Что: дампы баз PostgreSQL (`pg_dump -Fc`, каждая отдельно), `/var/lib/devuz/office`, `/etc/devuz`, сертификат Caddy; модели — нет. Куда: диск с меткой `DEVUZ-BACKUP` (монтируется только на время копии, `noexec`; подготовить — `devuz-backup prepare-usb /dev/sdX --yes`) и S3 DevUz (`/etc/devuz/backup/cloud.env`: только `BACKUP_S3=https://хост/корзина`, `BACKUP_S3_KEY_ID`, `BACKUP_S3_SECRET`). Шифрование — ключом клиента `/etc/devuz/backup/password` (0600, 6 групп по 4 знака, создаётся сам; копия — «Офису» в `/etc/devuz/office/backup-key`, чтобы руководитель его распечатал). Хранится 7/4/6 (дни/недели/месяцы). Итог — `devuz-backup status` (JSON). Восстановление — `devuz-backup restore usb|cloud [копия]`; на новой коробке — `key-set` (ключ с листа) и `DEVUZ_BACKUP_FROM=<номер старой>`.
- Выход наружу: `devuz-svc-cloudflared` (туннель Cloudflare, cloudflared 2026.10.1 с нашей подписью), по умолчанию выключен; `devuz-tunnel on https://<адрес>` (ключ туннеля — на stdin, хранится `/etc/devuz/tunnel/token` 0600, в контейнер — через `/run`), `off`, `forget`, `status`; журнал `/var/lib/devuz/tunnel.log`. Туннель ведёт только на внешний вход Caddy `http://127.0.0.1:8180`: он ставит `X-Devuz-Via: tunnel` (внутренний вход эту метку стирает) и адрес посетителя из `Cf-Connecting-IP`; что пускать снаружи — решает «Офис». Адрес снаружи — «Офису» в `/etc/devuz/office/public-url`. Туннель в Cloudflare (имя, ingress на `http://127.0.0.1:8180`) заводит DevUz.
- ИБП (этап 2 плана «Офиса», 05.11): `devuz-ups`.
  - **Что делает.** Ищет USB-ИБП (`nut-scanner -U`, раз в минуту, пока не
    найдёт) и поднимает NUT: драйвер, `upsd` только на `127.0.0.1:3493`,
    `upsmon`. Настройки — в `/run/devuz/nut`, пароль `upsd` новый при каждом
    запуске. Свои юниты пакета NUT выключены пресетом: без ИБП они бы
    падали.
  - **Свет пропал или вернулся** — `ups-notify`: строка в журнал,
    `/run/devuz/power.log` и сразу новый `box.json` (поле `power`).
  - **Заряд на исходе** (`OB LB`) — `ups-shutdown` → `systemctl poweroff`:
    службы останавливаются по порядку.
  - **ИБП нет** — `power.state = none`, служба просто ждёт.
  - **Тест в Actions** — подставной ИБП (`dummy-ups`, файл состояния):
    сеть, батарея, сеть, «заряд на исходе» — вызов выключения. В тестовом
    образе выключения нет, только отметка (`ups-test-noshutdown`).
- Распознавание речи (этап 4а плана «Офиса», 05.11): `devuz-svc-stt`.
  - **Образ — наш**: `tools/images/stt` собирается в Actions и
    подписывается, как остальные. Внутри только `whisper-server` из
    whisper.cpp v1.9.5 (MIT, закреплён коммитом, сборка под AVX2) на
    закреплённой основе Debian 13. Готовый образ whisper.cpp (~500 МБ: с
    исходниками, компилятором и моделью) в `/usr` на 2 ГБ не влез бы.
  - **Голосовые OGG/Opus** (Telegram, WhatsApp) переводит `opusdec`. Сервер
    зовёт `ffmpeg`, а в образе вместо него маленький сценарий. WAV, MP3 и
    FLAC whisper читает сам, m4a — нет.
  - **Мимо «Ядра» не пройти.** Ключа у `whisper-server` нет, поэтому у
    контейнера нет сети (`Network=none`). Сервер слушает 127.0.0.1:8082
    внутри себя, а наружу через `socat` выведен только сокет
    `/run/devuz/stt/stt.sock` (0600, root). «Ядро» ходит в него: у бэкенда
    поле `socket`.
  - **Модель** — как у чата: `/etc/devuz/stt-model`, каталог в
    `/var/lib/devuz/models`, подписанный манифест, файл весов `.bin`.
    Проверка — `devuz-stt-verify` (`models-verify --stt`). Речь идёт в
    `devuz-ai.slice` и с `Nice=10`, ниже чата.
  - **«Ядро»**: `POST /v1/audio/transcriptions?model=stt&language=…`, тело —
    файл до 50 МБ. Ответ — текст, язык, длительность, реплики со временем.
    У речи своя очередь в таблицах всех классов. В учёт пишутся размер и
    длительность записи, текст — нет. У токена «Офиса» есть задача `stt`
    (договор v3 в `docs/plans/week-06.md`).
  - **Тест в Actions**: модель whisper small (5 бит, ~190 МБ), фразы
    синтезированы `espeak-ng` при сборке. Русская (OGG/Opus) и узбекская
    (WAV) → текст через «Ядро», замер времени. Ещё проверяется, что порта
    нет, а модель с чужой подписью не грузится.
  - **Второй движок — GigaAM Multilingual v2** (28.11, `devuz-svc-stt-gigaam`,
    `tools/images/stt-gigaam/README.md`): русский и узбекский одной моделью,
    язык `auto`. Движок выбирают данные: `format:` манифеста модели из
    `/etc/devuz/stt-model` — `ggml` (или нет строки) → whisper,
    `onnx-gigaam` → GigaAM. Сокет и HTTP те же (`/inference`, verbose_json),
    поэтому «Ядро» не менялось (только комментарии); при `auto` GigaAM
    отдаёт `language: null`. Проверок модели две, по одной на службу
    (`devuz-stt-verify` — `--engine whisper`, `devuz-stt-gigaam-verify` —
    `--engine gigaam`): чужой формат — после подписи код 0 и ничего не
    пишется; служба чужого движка пропускается `ExecCondition=` →
    `/usr/lib/devuz/stt-engine` (читает `format:`). `box.json`: `stt` —
    служба того движка, что нужен модели.
  - **Образ GigaAM** — Debian 13 + numpy + onnxruntime 1.32 (колесо PyPI по
    sha256, без pip), свой `engine.py`/`server.py`: лог-мел, RNN-T, словарь
    без torch и без кода авторов. ~100 МБ сжатым в `/usr`.
  - **Модель GigaAM** — экспорт в ONNX в задаче `gigaam-model` (`build.yml`,
    `tools/stt-gigaam-model/export.py`, код авторов только там, без секретов),
    веса float16 с `Cast` (без потерь, 1,6 ГБ), сверка нашего кода с torch
    авторов буква в букву; результат — кэш Actions, подпись — в задаче
    `build` тестовым ключом. В `/usr` не влезает: тест в ВМ (8 ГБ памяти,
    диск 12 ГБ) качает её с раннера. Память службы ~3,5 ГБ, фраза 5 с —
    ~0,55 с на 4 ядрах.
  - **Две модели речи** (28.11, договор v4): на Про и старше — основная
    GigaAM и вторая, узбекская, whisper (rubaistt) на своём сокете
    (`devuz-svc-stt-uz`, `/etc/devuz/stt-model-uz`, `models-verify --stt-uz`
    — только ggml; `ExecCondition=/usr/lib/devuz/stt-uz-allowed` — на Лайт
    пропускается). Маршрут — в «Ядре»: у задачи `stt` поле `uz` в
    `tasks.pro.json`/`tasks.jarvis.json`; `language=uz` → вторая, `auto` →
    основная, потом язык по тексту кодом (`core/stt-lang.js`) и повтор на
    второй для узбекской или смешанной фразы. Второй нет — отвечает
    основная. В ответе `model` и `detected`. Замер — задача `stt-hybrid`,
    `route.js` подключает тот же `stt-lang.js`: правило не ошиблось ни разу
    (170 фраз), гибрид = потолку — живая речь 18,1% против 30,3% у одной
    GigaAM, телефон 20,7% против 37%, русский те же 2,5% (итоги —
    `docs/stt-uz-results.md`). Цена — узбекская фраза распознаётся дважды
    (~0,56 реального времени на 4 ядрах). Повтор на той же GigaAM с `uz` —
    хуже (42%), не годится.
  - **Свои слова клиента**: `/var/lib/devuz/stt-words/words.txt` (пишет
    «Офис», «Ядро» читает), `core/stt-words.js`: whisper — подсказка
    (`prompt` + `carry_initial_prompt` whisper-server v1.9.5, до 200 знаков:
    сервер берёт не больше 224 токенов и режет начало), любой движок —
    исправление кодом (кириллица = латиница, короткие — только точно, частые
    слова и слова с окончанием не трогает). Подсказки словами внутри GigaAM
    нет: цикл RNN-T зашит в граф `advance.onnx`, смещение к словам требует
    вынести декодер из графа — не делали.
  - **Проверки**: `tests/stt-text.test.js` (правило языка, слова),
    `tests/core-stt.test.js` (настоящий `server.js` с поддельными серверами
    речи, пути — `DEVUZ_CORE_ROOT`, только для раннера), `models-safe.sh`
    (`--stt-uz`, класс коробки), в ВМ — шаг 6 `stt-gigaam-test` (вторая
    служба на тестовой whisper small).
- Живой поток речи и суфлёр звонка (29.11, договор v6).
  - **Почему псевдопоток, а не потоковый граф авторов.** У GigaAM
    Multilingual v2 потоковый граф есть (окно 160/320/640 мс), но на наших
    записях он ошибается на 2–4 пункта чаще записи целиком (русский 4,5%
    против 2,5%), считает в 2,5 раза больше и требует второго набора весов
    (~3 ГБ). Поэтому `stream.py`: детектор речи режет поток на фразы (пауза
    0,5 с), пока фраза идёт — она распознаётся заново (промежуточный текст,
    не чаще 2 × время счёта, не в паузе), кончилась — окончательный текст по
    всей фразе (точность — как у записи целиком), фраза длиннее 10 с
    режется. Цифры — `docs/stt-uz-results.md`, замер — задача `stt-stream`.
  - **Детектор речи** — Silero VAD v6.2.1 (MIT, ONNX ~2,3 МБ в образе
    GigaAM, sha256 в `Dockerfile`, `vad.py`); им же режутся длинные записи
    (`split_by_vad`, куски без речи не распознаются). whisper-server — с
    `--vad` (Silero v6.2.0 в ggml, тоже закреплён): без него whisper на
    тишине звонка придумывал фразу (тест АТС краснел и на main).
  - **Служба GigaAM**: `POST /stream` (PCM s16le 8/16 кГц кусками →
    NDJSON `ready/partial/final/end`), `/health` называет детектор (`vad`);
    приоритет `x-devuz-priority`: `live` распознаётся сразу, остальное — по
    куску до 25 с под замком (ночная запись держит поток ≤ одного куска).
  - **«Ядро»**: `POST /v1/audio/stream?model=stt-live` (`core/stt-stream.js`
    + `stream()` в `server.js`): поток в очередь не встаёт, предел — поле
    `streams` бэкенда (Про 4 голоса, Джарвис 12), учёт — строка на поток;
    окончательная фраза при `auto` и двух моделях — язык по тексту и повтор
    на узбекской модели звуком из последних 60 с потока; служба без потока
    (whisper, `/health` без `vad`) — «Ядро» режет по паузам громкостью само
    и шлёт фразы в `/inference` (только `final`). Задача `stt-live` — в
    таблицах Про и Джарвиса, на Лайт — `unavailable`; у токена «Офиса» есть.
  - **Мост АТС** `devuz-svc-pbx-live` (`/usr/lib/devuz/pbx-live/bridge.js`,
    образ Node, сеть хоста ради петли, только чтение, без прав): `LIVE=1` в
    `calls.conf` → план набора снимает голос каждого канала `ChanSpy(…,qosE)`
    в местном канале (`Originate`), `AudioSocket` отдаёт его на
    127.0.0.1:9092; UUID — цифрами (голос, направление, номер звонка); мост
    шлёт поток в «Ядро» токеном `pbx-live` (stt-live, live) и пишет реплики в
    `/var/lib/devuz/calls/live/<день>/<id>.jsonl` + событие `live`.
    `pbx-live-allowed`: Про и старше и LIVE=1; `pbx-apply` запускает или
    гасит мост, LIVE=0 отзывает токен. Уборка — как записей.
  - **Внутренний номер (v6.1, 01.12)**: в контексте `devuz-live` номер берётся
    из имени канала (`PJSIP/101-…`; канал транка номера не даёт) и до
    `Originate` пишется `System(echo … > /run/devuz-pbx-live/<UUID>.t && mv …)`
    — метка на голос в `/run/devuz/pbx-live` (0700, смонтирована в обе
    службы). Мост (`takeExt`) читает её и удаляет, метки старше часа
    убирает; `ext` — в репликах голоса, событие `live` — `ext`/`exts`,
    повтор события, когда пришёл голос с новым номером. В UUID номер не
    влез: после 18 цифр времени и номера звонка (UNIQUEID 11–14 цифр) места
    почти нет.
  - **Проверки**: `tests/stt-gigaam-test.py` (поток, нарезка по VAD,
    приоритет), `tests/core-stream.test.js`, `tests/pbx-live.test.js`,
    `tests/pbx-test.sh` (LIVE в плане набора), образ на раннере (поток
    `live16k.raw`), в ВМ — `stt-gigaam-test` (VAD, STREAM_LIVE, STREAM_FINAL
    с задержками; клиент — `stt-live-client.js` в контейнере Node) и
    `pbx-test` (LIVE_LITE_SKIP, LIVE_UP, LIVE_CALL — настоящий звонок через
    ChanSpy/AudioSocket, LIVE_EXT_IN, LIVE_EXT_INTERNAL, LIVE_CORE, LIVE_OFF).
- Телефония (28.11, первый шаг плана звонков, договор v5): АТС в коробке.
  - **Службы** — `devuz-svc-pbx` (Asterisk 22 LTS, `tools/images/pbx`,
    подписанный образ в `/usr`; Debian 13 Asterisk не везёт — основа sid по
    отпечатку и снимок `snapshot.debian.org`, версия закреплена) и
    `devuz-svc-pbx-calls` (тот же образ, разбор записей, без сети). Только
    Про и старше (`pbx-allowed`, как `stt-uz-allowed`). Включаются файлами
    «Офиса» `/etc/devuz/pbx/{trunk,phones}.conf`; применить —
    `/etc/devuz/pbx/apply` (`devuz-pbx-apply.path` → reload без обрыва
    звонков, ошибка — АТС на прежних, причина в `box.json` `pbx.error`).
  - **Права**: обе без прав ядра, NoNewPrivileges, корень только для чтения;
    АТС — сеть хоста (SIP 5060, RTP 10000–10999), AMI/ARI/HTTP выключены,
    модули по списку; свой ломоть `devuz-tel.slice` (вес 500, MemoryLow 256M);
    разбор — `devuz-ai.slice`, Nice 19, IO idle.
  - **Файрвол**: наборы `pbx_trunk4/6`, `pbx_lan4/6` в `firewall.nft`
    заполняет `pbx-setup` при старте и чистит при остановке: оператору —
    адреса `TRUNK_HOST` и `TRUNK_ALLOW`, телефонам — частные сети самой
    коробки; ничего не задано — ничего не открыто. Перезагрузка правил
    файрвола перезаполняет наборы работающей АТС.
  - **Настройки Asterisk** собирает `pbx-setup` (bash, файлы «Офиса» — как
    данные) в `/run/devuz/pbx/conf` (0700/0600; пароли только там и в
    `/etc/devuz/pbx`, в журнал не попадают); файлы меняются внутри папки, а
    не подменой папки — она смонтирована в контейнер.
  - **Записи**: каждый звонок — Ogg/Opus прямо из Asterisk: оба голоса и по
    файлу на голос (rx/tx, Asterisk 22 сам выравнивает их тишиной), итог —
    `devuz-call-end` из обработчика отбоя (номера — только цифры и «+»).
    `devuz-calls` переносит в `/var/lib/devuz/calls/<день>/<id>/`
    (`call.json`, `call.ogg`, `client/operator.ogg` или `caller/callee.ogg`)
    и дописывает события `events/<день>.jsonl` — так «Офис» узнаёт о звонке
    и расшифровке (без сокетов и вебхуков: файл переживает перезапуск
    «Офиса»). Папка 0700, видит только «Офис» (только чтение).
  - **Расшифровка** — через «Ядро» токеном `pbx` (`/etc/devuz/pbx-calls/
    core-token`, задача stt, приоритет night), по одной записи, голоса
    отдельно, реплики вместе по времени в `transcript.json`; «Ядро» занято
    (401/429/5xx) — повтор с паузой до часа, 8 попыток.
  - **Срок хранения** — `RETENTION_DAYS` в `/etc/devuz/pbx/calls.conf`
    (30 по умолчанию, 90 — облако DevUz), `devuz-pbx-clean.timer` ночью
    удаляет папки дней и файлы событий старше.
  - **box.json**: поле `pbx` (служба, транк registered/unregistered/by-ip,
    звонков за сутки, объём записей, свободно на /var, срок, ошибка).
  - **Проверки**: `tests/pbx-test.sh` на раннере (настройки и ошибки в них,
    пароли не в выводе, наборы файрвола, итог звонка, разбор записей с
    поддельным «Ядром», повтор, уборка); в ВМ — шаг «Тест АТС»
    (`pbx-test`): Лайт пропускает, права, файрвол, второй Asterisk как
    оператор (регистрация по паролю, телефоны 101/102), внутренний, входящий
    и исходящий звонки, расшифровка тестовой whisper small, apply, уборка.
- «Состояние коробки» для «Офиса»: `devuz-status.timer` раз в минуту пишет `/run/devuz/status/box.json` (0644; в контейнер «Офиса» — только чтение): версия, время работы, класс, номер коробки (12 знаков machine-id — им же названы хранилища копий), процессор, память, диск `/var`, модель, службы `devuz-svc-*`, итог копий (`devuz-backup status`), выход наружу, канал поддержки, питание (`power`, ИБП). Секретов и данных клиентов там нет.

- Сборка и все тесты — только GitHub Actions (`build.yml`); критерий готовности — зелёный Actions.
- Ядро: версия в `kernel.lock`, пакеты в GitHub Release `kernel-<версия>`; выкладывает `kernel.yml` (единственный workflow с правом записи).
- `tools/prepare-packages.sh` перед сборкой: ядро из Release + пустой пакет `devuz-no-initramfs` (чтобы не ставился dracut).
- Разметка образа: ESP и слоты A/B по три раздела (usr, usr-verity, usr-verity-sig). Ярлык слота `devuz_<версия>`, свободный — `_empty`. Root в образе нет: его создаёт `systemd-repart` в initrd при первой загрузке (`/usr/lib/repart.d/50-root.conf`, пакет `systemd-repart` в initrd через `InitrdPackages=`); в QEMU диск растёт до 8 ГБ (`RuntimeSize=`).
- Root зашифрован: `Encrypt=tpm2` в `50-root.conf` — LUKS2, ключ в TPM по PCR 7 (Secure Boot) + подписанной политике PCR 11 (подпись в UKI, `systemd-measure`, тот же ключ). В initrd и образе `systemd-cryptsetup` и `libtss2-*` (systemd открывает их через dlopen). В тесте `TPM=yes` (swtpm).
- `/etc` при первой загрузке: `mkosi.finalize` сохраняет `/etc` сборки в `/usr/share/factory/etc`, `devuz-factory-etc.service` (до firstboot/sysusers/tmpfiles) копирует его в пустой `/etc`, ничего не перезаписывая. Мастер первой загрузки выключен (`systemd.firstboot=no` в UKI).
- `/usr` под dm-verity: `usrhash=` в UKI, systemd находит разделы по UUID из хеша.
- UKI: `devuz_<версия>+3.efi` (3 попытки); `systemd-bless-boot` засчитывает после `devuz-ready.service`; `FailureAction=reboot`.
- Обновления: `/usr/lib/sysupdate.d/*.transfer`, адрес-заглушка `updates.devuz.invalid`; тест подменяет его через `/etc/sysupdate.d`. Подпись `SHA256SUMS.gpg` проверяется (`gpg` в образе, открытый ключ в `/usr/lib/systemd/import-pubring.gpg`; в Actions тестовый GPG-ключ на лету, в образ — через `--extra-tree`).
- Два образа из одних рецептов. **Боевой** (без профиля) — артефакт и коробки: тестовых служб нет, в UKI `systemd.import_credentials=no` (учётные данные systemd не принимаются ни с ESP, ни из SMBIOS). **Тестовый** (`--profile=test`, `mkosi.profiles/test/`) — на нём все тесты загрузки: `devuz-test.service` с `ConditionCredential=devuz.test` (через SMBIOS, `mkosi vm --credential=`), значения `selftest`, `update,http://10.0.2.2:<порт>/,<версия>` (другие адреса отклоняются), `luks` (TPM открывает root; после изменения PCR 7 — как при чужих ключах Secure Boot — не открывает; ключ восстановления открывает), `emergency`. Workflow проверяет, что боевой образ без тестового.
- Ручные режимы `build.yml` (`sabotage`): `no-kernel`, `emergency`, `corrupt-usr`, `unsigned` (должны быть красными).
- Ключи: тестовые генерируются в Actions на лету (`mkosi genkey`), в репозитории ключей нет никогда.
- Secure Boot: `SecureBoot=yes`, `SecureBootAutoEnroll=no` (иначе тестовый ключ уедет в коробку); в тесте `Firmware=uefi-secure-boot` + `FirmwareVariables=custom` (нужен `virt-fw-vars` — добавлен в `mkosi.tools.conf`).

- Контейнеры: Podman (Debian 13) + quadlet. Политика `/usr/share/devuz/containers/policy.json` (в `/etc` — ссылка, чтобы обновлялась вместе с `/usr`) — по умолчанию отказ, из любого реестра только образ с нашей sigstore-подписью (`matchRepository`), ключ `/usr/lib/devuz/keys/containers.pub` (в Actions — тестовый cosign 2.4 на лету, через `--extra-tree`). Тестовый реестр — `registry:2` на раннере, `10.0.2.2:5000` (адрес повешен и на `lo` раннера).
- Сторож: все долгие службы называются `devuz-svc-*` (и контейнеры quadlet `devuz-svc-*.container`) — по префиксу имени им достаётся `devuz-svc-.service.d/10-watchdog.conf`: `Restart=on-failure` через 2 с, 3 падения за 10 мин — `failed` и один раз `devuz-alert@<служба>` (строка `DEVUZ-ALERT` и файл в `/var/lib/devuz/alerts`).
- Службы: PostgreSQL (`devuz-svc-postgres`, без сети, сокет `/run/devuz/postgres`, данные `/var/lib/devuz/postgres`) и Caddy (`devuz-svc-caddy`, сеть хоста, `tls internal`, `https://devuz.local`, API управления выключен, проверка здоровья — `http://127.0.0.1:2080`) — quadlet в `/usr/share/containers/systemd`, проверка здоровья → при сбое контейнер убивается и сторож поднимает. **Образы служб — в `/usr`** (`/usr/share/devuz/images/*.tar` + `images.list`, под verity): `devuz-images.service` грузит их в Podman, у служб `Pull=never` — интернет коробке не нужен. Имена — наш реестр `ghcr.io/egeg23/devuz-*` (оттуда — только обновления). Подпись проверяется при сборке той же политикой (`skopeo --policy`), в политике `oci-archive` разрешён только из `/usr/share/devuz/images`.
- Канал поддержки: `devuz-svc-tailscale` (контейнер Tailscale, сеть хоста, `/dev/net/tun`, только `NET_ADMIN NET_RAW`, корень только для чтения), по умолчанию выключен: `ConditionPathExists=/var/lib/devuz/support-on`. Кнопка — `devuz-support on|off|status` (`status`: on / off / on-failed). Настройки — `/etc/devuz/support.env`, только `SUPPORT_SERVER=https://…` и `SUPPORT_KEY=…`; клиенту передаются только они (маршрутов, выхода в интернет, SSH канал не открывает), `TS_AUTH_ONCE`, диагностика в Tailscale Inc. выключена (`--no-logs-no-support`). Каждый запуск/остановка клиента — строка в `/var/lib/devuz/support.log` и в системный журнал. В тесте — Headscale 0.26 на раннере (`http://10.0.2.2:8085`, http разрешён только тестовым файлом `/usr/lib/devuz/support-allow-http`).
- «Ядро» v1: `devuz-svc-core` (Node без пакетов, `/usr/lib/devuz/core/server.js`, образ Node — в `/usr`), `127.0.0.1:8090` и сокет `/run/devuz/core/core.sock`. API `/v1/health`, `/v1/models`, `/v1/chat/completions` (model = задача: `chat`, `code`…; таблица коробки `/usr/share/devuz/core/tasks.json`, перекрывает `/etc/devuz/core/tasks.json`). Токены приложений — sha256 в `/etc/devuz/core/apps.d/<app>.json` с задачами и приоритетом; приоритет можно только понизить; учёт — `/var/lib/devuz/core/usage-ГГГГ-ММ-ДД.jsonl` (без текста запросов); очередь live > chat > staff > night на каждый бэкенд, предел очереди `max_queue` → 429, модель молчит дольше `timeout_s` → 504, бэкенд http или https. Битая таблица в `/etc` не подменяется заводской (при перечитывании остаётся прежняя). Вход в формате Anthropic — `POST /v1/messages` (токен в `x-api-key` или `Authorization`; инструменты, поток событий из готового ответа; перевод — `core/anthropic.js`, по образцу `lib/llm/openai-compat.ts` студии): код студии на SDK Anthropic работает без переделки. Перечитать настройки — `systemctl reload devuz-svc-core`. Контейнер: только чтение, без прав ядра. Полный аудит «Ядра» (03.11) — 19 находок, исправлены в PR после #27 и 16.11 (старение приоритета). Старение: каждые `age_s` ожидания (поле бэкенда в tasks.json, по умолчанию 60 с, 0 — выключено) запрос поднимается на ступень, но не выше chat — ночные задачи днём не голодают, live всегда первый; выбор следующего — `core/queue.js`, проверка без коробки — `tests/core-queue.test.js` (`node --test`, на раннере до сборки). В тесте — поддельная модель `devuz-svc-mockllm` (127.0.0.1:8091).
- Класс коробки: `devuz-box-class` (`/usr/lib/devuz/box-class`) при загрузке — заводская запись `/etc/devuz/factory.json` (поле `class`), потом `/etc/devuz/box-class`, иначе по железу (NVIDIA ≥2 — `jarvis-max`, 1 — `jarvis`, память ≥100 ГБ — `pro`, иначе `lite`; у видеоядра AMD к памяти прибавляется отданная ему в BIOS, `mem_info_vram_total`), пишет `/run/devuz/box/box.json` (`class`, `source`, `ram_gb`, `nvidia_gpus`, `gpu`, `amd_gpu`, `accel`) и ставит `devuz-ai.slice` потолок памяти (Лайт/Про — всё, кроме 6 ГБ; Джарвис — 3/4 ОЗУ). «Ядро» берёт `tasks.<класс>.json` (очередь 5 / 15 / 50 — «людей сразу» из презентации); задачи, которой на этой модели нет, — 404 с подсказкой, на какой коробке она есть (`unavailable` в таблице). Проверка — `tests/box-class.sh` на поддельных /sys и /proc.
- Модель на видеоядре (03.12): образ `devuz-llama:b12030` — наш (`tools/images/llama`): llama-server из закреплённого коммита, Vulkan (Mesa RADV 25.0.7 из снимка Debian 13, другие драйверы Vulkan и lavapipe убраны) и процессор AVX2 в одном файле; сжатым 131 МБ (готовый образ llama.cpp был 309). Две службы на одном 127.0.0.1:8081 и одной проверке модели: `devuz-svc-llm` (процессор, `LLAMA_ARG_DEVICE=none`) и `devuz-svc-llm-vulkan` (только узел рендера `/dev/dri/devuz-amd-render` → `renderD128`, имя даёт udev `70-devuz-gpu.rules`; все слои видеоядру). Выбор — `ExecCondition=/usr/lib/devuz/llm-accel cpu|vulkan` по `accel` из box.json: vulkan — видеоядро AMD на Лайт/Про; узла нет 30 с — процессор (запасной путь); `/etc/devuz/llm-accel` = `cpu` — запрет видеоядра. Джарвис (NVIDIA) — пока процессор, образ с CUDA — когда будет железо. GTT: `devuz-gpu-memory` до udev пишет `/run/modprobe.d/devuz-amd-gtt.conf` (`ttm pages_limit`/`page_pool_size` — вся память, кроме 8 ГБ) только при видеоядре AMD; строка ядра UKI одна на все классы и подписана, поэтому не меняется; amdgpu в initrd mkosi нет — успевает. В ВМ — `ACCEL_CPU` в тесте моделей.
- Проверка железа (03.12): `devuz-hw-check [--out] [--no-bench] [--speech]` — таблица OK/WARN/FAIL и `/var/lib/devuz/hw-report.json` (серийный из DMI): процессор (AVX2), память, NVMe (SMART через smartmontools, служба smartd выключена), сеть, видеоядро (amdgpu, GTT против ожидаемого, Vulkan — одноразовым контейнером образа модели без сети), TPM 2.0 и PCR, Secure Boot, температура (hwmon), скорость модели (запрос к 8081 ключом сервера) и речи (сокет, запись `/usr/share/devuz/hw-check/speech.wav` или `--speech`). Только читает; код 1 при FAIL. В ВМ — `HWCHECK` в тесте моделей.
- Имя коробки (03.12): `devuz-box-id` до службы имён и класса — переносит заводскую запись с раздела EFI (`devuz/factory.json`) в `/etc/devuz/factory.json` один раз со строгой проверкой, серийный (запись → DMI без заглушек → machine-id), имя `devuz-<серийный, [a-z0-9] до 20>` в `/etc/hostname` (если там заводское `devuz`; имя владельца не трогаем) и для служб `/run/devuz/box/{name,name.env,id.json}`. Caddy — сертификат на `{$DEVUZ_NAME}.local` и по-прежнему `devuz.local` (объявляет mDNS только своё имя: resolved псевдонимов не умеет); «Офис» видит `name`, `serial` в состоянии коробки и находит коробку объявлением DNS-SD `_https._tcp`. Проверка — `tests/box-id.sh`, в ВМ — `HOSTNAME`.
- Установщик (03.12): `devuz-install` — проверка железа первой, подпись `SHA256SUMS` ключом обновлений и sha256, только NVMe и не диск загрузки, подтверждение именем диска, запись, чтение назад и сверка, заводская запись на ESP. Проверка — `tests/install.sh` (loop-устройства на раннере). Документ для завода — `docs/factory.md`.
- «Офис» (место под него, неделя 6): `devuz-svc-office` — включается файлом `/etc/devuz/office/enabled`, образ `ghcr.io/egeg23/devuz-office:v1` из реестра только с нашей подписью (в открытую сборку не входит; код «Офиса» — в закрытом репозитории), `127.0.0.1:8100` за Caddy (`https://devuz.local/` → «Офис»; нет «Офиса» — страница «DevUz OK»), «Ядро» — по сокету с токеном `office` (`office-setup`: код первого входа — руководитель создаётся только с ним — 0600 в `/etc/devuz/office/setup-code`, пока «Офис» не настроен; токен 0600 в `/etc/devuz/office/core-token`, в «Ядре» — отпечаток, задачи chat/chat-uz/code/embed, приоритет live), данные — `/var/lib/devuz/office`, проверка здоровья — `node /app/health.js` в образе. База «Офиса» — роль и база `office` в PostgreSQL коробки (`office-setup`): вход по сокету с паролем `scram-sha-256` только для `office` в базу `office` (правило первым в `pg_hba.conf`), пароль 0600 в `/etc/devuz/office/db-password`; всем остальным — по-прежнему только `peer`. В тесте — заглушка `tests/office-stub`; там же образ «Офиса» без подписи и подписанный чужим ключом — отказ по подписи (`UNSIGNED_REFUSED`, `FOREIGN_KEY_REFUSED`).
- Модели: каталог `/var/lib/devuz/models/<имя>/` — веса, `MANIFEST` (name, release — номер выпуска, только растёт, version, license, format, строки `sha256 <хеш> <размер> <файл>`) и `MANIFEST.sig` (подпись ключом моделей `/usr/lib/devuz/keys/models.gpg`, в Actions — тестовый на лету). Какая модель — `/etc/devuz/llm-model`. `devuz-llm-verify.service` (`/usr/lib/devuz/models-verify`) проверяет подпись, имя, размер и sha256 каждого файла, лишних файлов нет; не прошла — сервер модели не стартует, сигнал один раз, сторож по кругу не гоняет. Сервер модели — `devuz-svc-llm` (llama.cpp `server-b12030`, CPU, образ в `/usr` по отпечатку), `127.0.0.1:8081`, в `devuz-ai.slice`, без прав, только чтение; «Ядро» ходит к нему как к бэкенду `llm`. В тесте — SmolLM2-135M-Instruct Q4_K_M (Apache-2.0, ~100 МБ, только в тестовом `/usr`).

## Грабли, на которые уже наступили

- Новую службу включать ссылкой в `/usr/lib/systemd/system/<цель>.wants/`, не только строкой в preset: preset пишет в `/etc` один раз при сборке, на стоящих коробках `/etc` не обновляется. Держит `tests/unit-links.sh`.
- Обновления сжатыми (`.usr.raw.zst`, PR #64, закрыт): в systemd 257 sysupdate → systemd-pull в раздел **не распаковал** zstd, в раздел легли сжатые байты, verity: «data block 0 is corrupted», emergency. Пока раздел публикуем несжатым; к сжатию — только после разбора исходников systemd 257 или сжатием на уровне HTTP.
- В образе нет `/etc/protocols` и `/etc/services` (пакета netbase): в правилах nft — только числа (`meta l4proto 58`, а не `ipv6-icmp`), иначе «Could not resolve protocol name». Проверка `nft -c` на раннере этого не поймает — у раннера файлы есть.

- mkosi v27.1: `--console=read-only` требует `systemd-pty-forward` (нет в systemd 257) → тест на `--console=native`.
- mkosi v27.1: `+&c` (счётчик попыток в имени UKI) есть в man, нет в коде → `+3` пишем в `UnifiedKernelImageFormat=` сами.
- systemd 257 в initrd сам не находит `/usr` без verity → с verity работает по `usrhash=`.
- `systemd-pcrlock-*` падают в QEMU (swtpm без AES-128-CFB) → выключены в preset до решения по TPM.
- `ManifestFormat=changelog` качает журналы с `metadata.ftp-master.debian.org` и роняет сборку при его сбоях → только `json`.
- Кэш Actions для `mkosi.cache` не сохраняется (`tar` не читает `/etc/shadow` с правами 000) → кэша нет, сборка с нуля 2–3 мин.
- С пустым `/etc` в Debian нет `awk` и др. (ссылки через `/etc/alternatives`); самопроверка не должна зависеть от таких программ.
- В версиях есть точки: имена UKI сравнивать без регулярных выражений.
- mkosi v27.1: `--forward-journal` не работает (`systemd-journal-remote` из tools tree: «Unknown socket passed on fd:4», гость висит на `systemd-journal-flush`) → читаем консоль hvc0.
- mkosi v27.1 + `FirmwareVariables=custom` + tools tree: файл `OVMF_VARS_4M.fd` ищется на раннере, а не в tools tree → в workflow ставим `ovmf` на раннер.
- systemd-stub 257 дописывает к строке ядра `io.systemd.stub.kernel-cmdline-extra` из SMBIOS и под Secure Boot (отказ только в confidential VM): кто управляет SMBIOS (прошивка, гипервизор), может дописать и `usrhash=`. От того, у кого в руках диск, это не открыто (ESP не влияет на строку ядра подписанного UKI). Прежняя запись «под SB не берёт» была неверной (аудит недели 3).
- systemd-stub берёт `*.cred` с ESP (`/loader/credentials/`, `<UKI>.extra.d/`) без проверки подписи, а PID1 их импортирует → через `tmpfiles.extra` и т. п. — код от root. Закрыто `systemd.import_credentials=no` в боевом UKI; тестовые механизмы — только в профиле test (аудит недели 3).

- systemd 257: `OnFailure=` срабатывает на каждом падении службы с `Restart=`, даже если её потом поднимут → в правиле сторожа `RestartMode=direct` (сигнал только когда попытки кончились).
- После действия `systemd/mkosi` на раннере выгружены профили AppArmor: `docker run` без `--security-opt apparmor=unconfined` падает («docker-default profile could not be loaded»).
- Podman 5.4 quadlet: в `HealthCmd=` кавычки не доживают до оболочки (`node -e "…"` ломается, проверка здоровья всегда падает, контейнер убивается) → сложную проверку кладём в файл (`HealthCmd=node /app/health.js`).
- mkosi v27.1 `mkosi vm` сам дописывает в строку ядра (SMBIOS) `SYSTEMD_SULOGIN_FORCE=1`, `systemd.wants=network.target`, `console=hvc0`: тестовая загрузка мягче боевой. В тестовом профиле `KernelCommandLineExtra=SYSTEMD_SULOGIN_FORCE=0` (аудит Б).
- systemd-boot: `default` в неподписанном `loader.conf` перебивает счёт попыток и сортировку версий (аудит Б).
- При отказе TPM `systemd-cryptsetup` ждёт пароль на консоли бесконечно; `systemd-repart` без места для root выходит с 0 («No changes»), дальше initrd уходит в emergency (аудит Б).
- Debian: `systemd-sysupdate` и ключи `import-pubring.gpg` — в пакете `systemd-container` (аудит В предлагал его убрать — нельзя).

- Замер речи на узбекском (27–28.11, `tools/stt-bench`, задача `stt-uz`, итоги — `docs/stt-uz-results.md`): стандартный Whisper (small из коробки, medium, large-v3-turbo) узбекский не распознаёт — 92–113% ошибок в словах, русский 5–8%. Дообученные под узбекский callcenter medium и rubaistt v2 medium — 17,5–20,7% на живой ташкентской речи и через телефон, но русский у них сломан (41–45%). Сжатие до 5 бит точности не стоит. medium на процессоре не успевает за речью — нужен ускоритель. Дальше: две модели с выбором по языку либо многоязычная GigaAM v2 (её прогон ждёт решения владельца: модель грузится с кодом авторов). Правка `tools/stt-bench/**` перезапускает замер на 2 часа — итоги поэтому лежат в `docs/`.

- Служба GigaAM (28.11): onnxruntime из Debian 13 (1.21) на модели с весами float16 + `Cast` держит в памяти и float16, и float32 — 6,4 ГБ против 3,1 ГБ у колеса 1.32, и сыплет «Schema error» при импорте → колесо с PyPI. Python 3.13: модуля `cgi` нет — multipart разбираем сами. Узбекская фраза espeak-ng при `auto` у GigaAM — пустой текст (шум), при `uz` — целиком; тест шлёт `uz`. Одна проверка модели на две службы с `PartOf=` обеим ломалась бы: остановка пропущенной службы останавливает общую проверку, а через `Requires=` — работающую службу другого движка → проверок две. `podman --read-only` даёт tmpfs на /tmp, `docker --read-only` — нет (локально — `--tmpfs /tmp`). Экспорт модели — в `tools/stt-gigaam-model`, а не в `tools/stt-gigaam`: правка `tools/stt-gigaam/**` (и самого `stt-uz-gigaam.yml`) запускает 5-часовой замер.

- Замер GigaAM Multilingual v2 (28.11, `tools/stt-gigaam`, задача `stt-uz-gigaam`, итоги — `docs/stt-uz-results.md`): узбекское чтение 5,8%, русское 2,5% (лучше всех), живая ташкентская речь 30,3% (телефон 37%) против 17,5–21% у дообученных Whisper; 4,5 раза быстрее реального времени на 4 ядрах процессора, потоком 1,8. Рекомендация: GigaAM основной в коробку, дообученный Whisper — запасной для узбекского; окончательно — по расшифрованным звонкам пилота. Нужна своя служба (ONNX) за «Ядром» — следующий шаг.

- Телефония (28.11): Asterisk 22 падает при старте без `/usr/share/asterisk/documentation` («Stasis initialization failed») — документацию из образа не удалять. `/var/spool/asterisk` в пакете — 0750 asterisk: root без прав ядра в неё не войдёт, поэтому записи — в своей папке `/var/spool/devuz-pbx`. Записи в Ogg/Opus — расширение `.opus` (формат `ogg_opus`), не `.ogg`. Опция `S` у MixMonitor в 22 — уже по умолчанию. `channel originate` — модуль `res_clioriginate` (его грузит только подставной оператор теста). `chan_pjsip` требует `res_pjsip_pubsub`, `res_pjsip` — `res_geolocation`; у регистрации с `endpoint=` нужен `line = yes`. Подменённую папку (rename) работающий контейнер не видит — настройки менять файлами внутри смонтированной папки. `read` с `IFS=$'\t'` склеивает пустые поля — разделитель 0x1f. `docker --read-only` (в отличие от podman) не даёт tmpfs на /run и /tmp. Whisper small при `language=auto` на голосе телефона (8 кГц) принял русскую фразу espeak за польскую («Zdram swój…») — на коробке без GigaAM язык звонков задавать (`STT_LANGUAGE`). `devuz-pbx-apply.path` не перезапускает службу, пока она идёт: вторая запись `apply` во время применения терялась — `pbx-apply` сверяет отметку в конце и применяет ещё раз.

## Решения владельца

- PR сливаем squash сразу, как только Actions зелёный, не спрашивая.
- Сервер обновлений: пока на сервере владельца (DevUz), перед релизом — свой локальный.
- Платформа (03.11): госструктуры/медицина — шифрование, изоляция, шлюз обмена; магазин — стабильный API с версиями + манифест прав, песочницу строит коробка, ядро под приложения не переписываем; разработчик получает 60% подписки. Всё — `docs/plans/platform.md`.
- Реестр контейнеров — `ghcr.io/egeg23` (на моё усмотрение, 03.11). Коробка работает без интернета: образы служб — в `/usr`. Изолированным компаниям нужен доступ «Ядра»/«Офиса» к их данным на чтение: файлы, папки, диски, шары в локальной сети, git-репозитории (недели 5–7).
- Неделя 5 (03.11): облачная машина с GPU (шаг 5) — отложена, бюджета пока нет. Своё ядро с ключом DevUz и NVIDIA (шаг 6) — отложены до появления железа Джарвиса: собрать ядро и драйвер вместе и сразу проверить на образце (решение — на моё усмотрение, владелец согласен с обоими вариантами).
- Сервер: пользователь `devuz-ci`, Claude Code + `claude remote-control` в tmux (сессия `claude`), папка `~/work/devuz-os`. Выход наружу — через HTTP-прокси владельца (настроен в `~/.bashrc` и `~/.claude/settings.json` на сервере; в репозиторий не кладём). `/dev/kvm` на сервере нет → сборки только в Actions. Облачная сессия к серверу не подключается: серверные задачи — через сессию Remote Control в приложении Claude Code.
- Телефония (28.11): в коробке, только Про и старше; записи хранятся месяц (90 дней — если клиент пользуется облаком DevUz, настройкой); узбекский в приоритете; без интернета, образы в /usr.
- Линейка коробок (презентация «three models», 03.11): Лайт (до 5 человек), Про (до 15), Джарвис (до 50); ИИ-звонки — от Про, видео на Про — только ночью, сразу — на Джарвисе; функции режем данными (таблица задач по классу коробки + `requires` в манифесте), не кодом; интерфейс важнее ИИ (slices); панель управления — через git-репозиторий клиента с подписанными коммитами. Всё — `docs/plans/boxes.md`.

- Аудит В (03.11): PostgreSQL — вход по сокету только `peer`, пароль суперпользователя `/etc/devuz/postgres/password` (0600), мажор закреплён (17, `postgres-check` не даёт стартовать на чужих данных); Caddy и PostgreSQL без лишних прав; ломти `devuz-ui.slice` (Caddy, PostgreSQL, «Ядро»: вес 1000, `MemoryLow=1G`, `oom_score_adj -900`) и `devuz-ai.slice` (модели: вес 50); журнал на диске (1 ГБ, 3 месяца); `systemd-timesyncd`, пояс Asia/Tashkent, имя `devuz` (`systemd.hostname=`), mDNS `devuz.local`; sysctl (защита ссылок, без SysRq); выключены таймеры sysupdate (до «окна обновлений»), API Podman, автообновление контейнеров; сторож через 15 мин после сдачи пробует снова. `systemd-container` не убирать: в Debian в нём `systemd-sysupdate`.

- Аудит Б (03.11): аварийный режим и режим восстановления — 2 мин и перезагрузка (раньше вечное «Press Enter»; 3 такие перезагрузки = откат); загрузка не дошла до рабочего режима за 15 мин — перезагрузка; аппаратный сторож (`RuntimeWatchdogSec=30s`); сбой проверки обновлений — сигнал; корневые сертификаты в `/etc` — ссылка в `/usr` (обновляются с системой); TRIM сквозь LUKS (`devuz-luks-discard`, флаг в заголовке); `/etc` из заготовки сверяется после копирования (обрыв питания); тестовая ВМ без оболочки в аварийном режиме, как коробка.

- Аудит свежего кода (03.11): модель больше не держит загрузку (`DefaultDependencies=no` у `devuz-svc-llm` и проверки — `multi-user.target` их не ждёт); проверка модели — в `devuz-ai.slice`, `Nice=19`, IO idle, `openssl` вместо `sha256sum` (в ~5 раз быстрее), штамп `/var/lib/devuz/models-verified/<имя>` — без изменений файлов хеши не пересчитываются 30 дней (подпись — всегда); скрытые файлы и последняя строка манифеста без перевода строки — учтены; веб-интерфейс llama.cpp выключен (`--no-webui`), `N_PARALLEL=1`, `HealthStartPeriod=600s`; сигнал сторожа: повтор не больше 3 раз за загрузку и не для разовых служб; `fstrim.timer` включён; аппаратный сторож 2 мин; учёт «Ядра» хранится год.

- CodeRabbit, весь код, часть 1 — образ (03.11, служебный PR #39): «Ядро» — ожидание в очереди не дольше `max_wait_s` (по умолчанию 300 с, потом 503 с Retry-After: одна длинная генерация не держит остальных бесконечно), один токен в двух файлах приложений — оба отключены; сигнал сторожа — строка `DEVUZ-ALERT` раньше записи на диск (полный диск не глушит сигнал), попытка повтора засчитывается, только если повтор назначен; `models-verify` отдаёт серверу файл `.gguf`, а не первый в манифесте, `--check` не пишет штамп; аварийный режим — если перезагрузка не прошла, принудительная; PostgreSQL — 9 мин на восстановление после сбоя питания, проверка здоровья не убивает его посреди.

- CodeRabbit, весь код, часть 2 — сборка, тесты, документы (03.11, служебный PR #40): к серверу модели — только с ключом (новый на каждую загрузку, `/run/devuz/llm-key/key`, читает root; «Ядро» шлёт его, `key_file` в таблице задач) — мимо «Ядра» к модели не пройти (тест `NO_BYPASS`); закреплённое ядро без Release — сборка падает, а не берёт ядро из backports; поправлены документы (ядра Лайт, путь `box.json`, вход PostgreSQL `peer`). Отчёт недели 4 с адресом `box.local` оставлен как был — это история (имя сменилось в аудите В).

- Аудит «Ядра», последний пункт (16.11): голодание ночных задач днём — сделано старением приоритета, а не отдельным бэкендом. Порядок очереди считается в момент выбора (`core/queue.js`): ступень = своя минус по одной за каждые `age_s` ожидания, не выше chat; среди равных — кто встал раньше. `max_queue` → 429, `max_wait_s` → 503, `timeout_s` → 504 — как были. Проверка: юнит-тест `tests/core-queue.test.js` (дневной поток staff раз в 10 с не держит ночную дольше ~60 с; live ночная не обгоняет даже через час) и шаг `AGING` в тесте «Ядра» в ВМ (в тестовой таблице `age_s: 1`).

## Открытые вопросы

- Телефония (28.11), осталось: ~~живой суфлёр~~ — сделан 29.11 (договор v6), подсказки по репликам и экран звонка — в «Офисе»; настоящий транк узбекского оператора и NAT офиса (`TRUNK_EXTERNAL_IP`, медиа с других адресов оператора) — проверить на пилоте; SRTP/TLS к телефонам не включены (только локальная сеть); защита от подбора пароля телефонов (fail2ban-подобное) — нет, пароли длинные, SIP только из своей сети; расшифровка длинного звонка упирается в `timeout_s` 900 «Ядра» (час записи на whisper medium может не успеть) — резать запись на куски; образ АТС ~100 МБ сжатым (Asterisk тянет perl, icu, codec2) — урезать, если `/usr` станет тесен; записи хранятся открытыми на диске (диск зашифрован LUKS) — отдельное шифрование записей не делали.
- Две модели речи (28.11), осталось: какую узбекскую модель везти боевой
  (rubaistt или callcenter) и её подпись — с ключами моделей (неделя 8);
  скорость второго прохода на ускорителе коробки — на образце; проверка
  гибрида на настоящих смешанных звонках пилота (в замере почти нет русских
  фраз внутри узбекского звонка); подсказка словами внутри GigaAM (вынести
  цикл RNN-T из `advance.onnx`). Грабли: таблица задач тестового образа
  (`/etc/devuz/core/tasks.json`) главнее таблиц классов — тест двух моделей
  в ВМ подменяет её на время шага; `systemctl stop` службы whisper даёт
  «упала» (сторож назначает повтор) — тест сбрасывает это сам.
- Живой поток (29.11), осталось: задержка окончательного текста на 4 ядрах — ~2 с медиана, хвост до 4–6 с после конца фразы (счёт всей фразы заново; замер `stt-stream`, в ВМ — 1,7–2,1 с), первый промежуточный — 1,3–2,6 с от начала речи; на Про (больше ядер, ускоритель) — замерить на образце, сколько звонков разом; потоковый граф авторов — вернуться, если задержка на образце не устроит (цена — ~3 ГБ памяти и точность); `t0` реплик — по часам коробки, а не от начала записи; ChanSpy на канал до ответа (голос звонящего) проверен на подставном операторе, на настоящем транке — на пилоте; узбекская фраза в потоке при auto повторяется на второй модели (дважды счёт). Грабли: `whisper-server` без `--vad` на тишине пишет выдуманную фразу; «Ядро» узнаёт потоковую службу по полю `vad` в `/health`.
- Речь GigaAM (28.11), осталось: ~~потоковый режим~~ и ~~нарезка по VAD~~ — сделаны 29.11 (псевдопоток, Silero VAD); int8 (~0,8 ГБ, быстрее) не пробовали — только после замера точности на записях пилота; боевая подпись модели и доставка с сервера моделей — вместе с ключами (неделя 8); на Лайт (память) GigaAM ~3,5 ГБ — решить с классами коробок, какой движок по умолчанию на каком классе.

- Аудит свежего кода, осталось: `gpgv` не смотрит срок и отзыв ключа моделей — ротация только заменой `models.gpg` в `/usr` (решить с ключами, неделя 8); ~~отката версии модели нет~~ — сделано 16.11 (строка `release: <целое>` в манифесте обязательна, коробка помнит принятый номер в `/var/lib/devuz/models-release/<имя>`, меньший — отказ «откат», такой же — повтор; номер проверяется сразу после подписи, до хешей; тест на раннере `tests/models-safe.sh`, в ВМ — ROLLBACK_REFUSED); сервер модели монтирует весь `/var/lib/devuz/models` — монтировать только проверенный каталог; ~~обновлятель моделей — писать в `<имя>.new` и переименовывать каталог~~ — сделано 16.11 (`/usr/lib/devuz/models-install <каталог>`: копия в `<имя>.new`, `models-verify --dir`, обмен каталогов `exch` (renameat2), нет его — два rename; номер выпуска запоминается только после подмены; работающий сервер читает старые веса через mmap; штамп теперь по именам файлов без пути — проверка `.new` годится и после переименования; в ВМ — INSTALL_SWAP; скачивание с сервера моделей — ещё нет, оно просто положит каталог и позовёт `models-install`); fs-verity для весов вместо sha256; аварийная перезагрузка после отката без счётчика — бесконечный цикл (считать в EFI-переменной, после 5 — ждать); веса IO работают только с BFQ/io.cost — проверить планировщик на коробке.

- Аудит Б, осталось (неделя 8, ключи и сервер): (1) **откат на старый подписанный UKI** с одним доступом к диску — TPM отдаёт ключ любому UKI с нашей подписью. Нужны раздельные ключи (`SecureBootKey`, `VerityKey`, `SignExpectedPcrKey` — есть в v27.1), ключ подписи PCR — новый на каждый выпуск, после удачной загрузки — перезапись слота TPM (`systemd-cryptenroll --wipe-slot=tpm2 …`); пока — пароль на прошивку; (2) ~~аварийный режим **в initrd**~~ — сделано 16.11: `mkosi.initrd.conf` → `ExtraTrees=mkosi.initrd.extra`, drop-in'ы emergency/rescue — 2 мин и перезагрузка (без счёта пауз: reboot-guard живёт в основной системе); проверка — строка в initrd боевого UKI; ключ восстановления с выдачей владельцу и `headless`; (3) боевой ключ обновлений без срока, в `import-pubring.gpg` — текущий и следующий; (4) заморозка обновлений: подписанная дата выпуска, сигнал «N дней без нового манифеста»; (5) что считается «хорошей загрузкой» — сейчас мёртвые контейнеры не мешают засчитать (решить вместе с панелью); (6) ~~ссылки включения новых юнитов на старых коробках~~ — сделано 16.11: все `devuz-*` с `WantedBy=` включены ссылками в `/usr/lib/systemd/system/<цель>.wants/`, проверка — `tests/unit-links.sh` на раннере; (7) ~~неподписанный `vmlinuz` на ESP~~ — сделано 16.11: `mkosi.finalize` убирает ядро пакета Debian из `/boot` (ESP собирается из него), если в `/usr/lib/modules/<версия>/` есть свой файл; проверка ESP через mtools в «Проверке боевого образа»; (8) правило: `*.addon.efi` боевым ключом не подписывать (PCR 12 не в политике); (9) ~~getty без `login`~~ — держит «Проверка пакетов» в сборке: пакетов `login`, `openssh-server`, `sudo` в образе нет.

- Аудит В, осталось: корень CA коробки — делать на заводе с ограничением имён, Caddy давать только промежуточный (неделя 8); ~~`systemd-oomd` и zram~~ — сделано 16.11 (zram: половина памяти до 8 ГБ, zstd; oomd: давление на память ≥50% 20 с или своп ≥90% — останавливается модель из `devuz-ai.slice`, `devuz-ui.slice` — `ManagedOOMPreference=avoid`; `psi=1` в строке ядра; тест MEMORY_GUARD); потолок памяти `devuz-ai.slice` по классу коробки; ~~файрвол nftables~~ — сделан 16.11 (`devuz-firewall`, `/usr/share/devuz/firewall.nft`: входящее drop, открыты 80/443, mDNS, ответы DHCP, ICMP, Tailscale; пересылка — drop; до сети; тест FIREWALL; новый вход — строкой с причиной); вход по IP в Caddy; обновления сжатыми (`.raw.zst`); NVIDIA-модули под lockdown — нужно своё ядро с ключом DevUz (к шагу 6 недели 5). Засчёт загрузки и TRIM на LUKS — вместе с аудитом Б.

- Аудит А (03.11), сборка: исправлено — ключи Debian по https с закреплённым sha256; индекс ядра проверяется по подписи `InRelease` (gpgv), хеши каждого .deb — в `kernel.lock` (файл читается как данные, не выполняется); образы служб и тестовые образы — по отпечатку (digest); actions — по SHA коммита; артефакты образа помечены `-testkeys`. Новое ядро — два PR: версия, затем строки `KERNEL_SHA256` из отчёта kernel.yml.
- Аудит А (03.11, вход снаружи): исправлены канал поддержки и образы на коробке. Осталось: (1) боевой Headscale (неделя 8): ACL — каждая коробка отдельно, только поддержка → коробка, коробки друг друга не видят; свой DERP вместо серверов Tailscale; повторная выдача ключа после сброса `/var`; (2) тест: второй узел, который не должен достучаться до коробки.

- CodeRabbit, часть 1, осталось: (1) **что считается «хорошей загрузкой»** — сейчас `devuz-ready` не ждёт «Ядро» и Caddy, загрузка засчитывается и при упавших службах; если требовать их, сломанные данные (не версия) дадут откат и цикл перезагрузок — решить вместе с панелью и счётчиком перезагрузок (неделя 6); (2) все коробки называются `devuz.local` — две в одной сети спорят за имя: уникальное имя с завода (`devuz-<серийный>`) — с заводской настройкой; (3) учёт токенов пропадает у обычных ответов больше 1 МБ — редкость, оставлено; (4) свои корневые сертификаты в `/etc` не живут (ссылка в `/usr`) — только через образ, так задумано (аудит Б); (5) если образы не загрузились, службы стартуют на прежнем подписанном образе — осознанно: лучше старая версия службы, чем никакой.
- Юрист до госзаказчика: персональные данные (хранение в стране), нужны ли национальные сертифицированные алгоритмы шифрования и сертификация (`docs/plans/platform.md`).
- **Ключ восстановления** — сделан 16.11 (`devuz-recovery-key`, `docs/recovery-key.md`): заводится на самой коробке после создания root, один, в `/var/lib/devuz/recovery-key` и `/etc/devuz/office/recovery-key` (0600), владельцу показывает «Офис». Тест ключей диска проверяет боевой путь. Перезапечатка TPM — `devuz-tpm-reseal` (каждую загрузку: TPM не отдаёт ключ → слот TPM заново ключом восстановления, политика PCR 7 + подписанная PCR 11; открытый ключ политики — `/usr/lib/systemd/tpm2-pcr-public-key.pem`, кладёт сборка из `mkosi.crt`, для боевого образа — из боевого сертификата). Тест — шаг 4 теста ключей диска. Осталось: ввод ключа на коробке без монитора (`headless`).

- Перезагрузки по кругу — сделано 16.11 (`reboot-guard`): аварийный режим и режим восстановления считают неудачные загрузки подряд в переменной EFI `DevuzFailedBoots` (без EFI — `/var/lib/devuz/failed-boots`); первые 3 — пауза 2 мин (откат версии как был), дальше вдвое до 60 мин, строка «нужен человек»; `devuz-ready` обнуляет. Проверка — `tests/reboot-guard.sh` на раннере. Не считаются: зависание 15 мин (`JobTimeoutAction`, само по себе редкое) и сбой в initrd (свой пакет в `InitrdPackages` — открытый вопрос аудита Б).
- Домен или IP + порт для сервера обновлений.
- PostgreSQL: вход по сокету только `peer` (пользователь ОС = роль базы), только внутри коробки; роли приложений — вместе с «Офисом» (неделя 6).
- `/etc` при обновлениях — сделано 16.11 (`factory-etc`): метка `/etc/.devuz-factory-etc` хранит версию; на первой загрузке новой версии в `/etc` докладываются только новые файлы заготовки, существующие (настройка коробки) и ссылки включения юнитов не трогаются. Правило: свои настройки — в `/usr` (drop-in'ы), новые юниты — ссылкой в `/usr/lib/systemd/system/*.wants`. Проверка — `tests/factory-etc.sh` на раннере и метка = версия в самопроверке (после A→B — B).
- Ручной режим `sabotage=emergency` (проверено 16.11, прогоны 43793659370 и 43793755344): после `isolate emergency.target` на 61-й секунде службы останавливаются, но ни `emergency.service`, ни строки `DEVUZ-EMERGENCY` reboot-guard, ни перезагрузки через 2 мин за 4 минуты нет — краснеет только по таймауту. **Путь «аварийный режим основной системы → пауза → перезагрузка» на деле не подтверждён** — разобрать на ВМ (`journalctl -b -u emergency.service` после ручного isolate; подозрение: tty-force на /dev/console или зависшие stop-задачи). Детектор `tests/boot-test.sh` уже ищет и `DEVUZ-EMERGENCY`/`DEVUZ-INITRD-EMERGENCY`.
- ~~Диск коробки — от 8 ГБ: понятное сообщение~~ — сделано 16.11: аварийный режим в initrd (`/usr/lib/devuz/initrd-emergency`) без раздела root пишет `DEVUZ-INITRD-NOROOT` с размерами дисков, дальше — 2 мин и перезагрузка.
- До недели 5: своё ядро на долгой ветке или идём за backports.
