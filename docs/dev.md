# Как работать подробно

Перенесено из CLAUDE.md: полные тексты разделов «Проект», «Границы», «Данные», «Стиль», «Как работать» и «Вольт». Краткая версия там.

## Проект
- Продукт **Shade**: приватный ИИ-ассистент встреч, запись, транскрипция и итоги на компьютере пользователя. Прежние рабочие названия «Aid Meetings» и «ShadeNotes» больше нигде не используются. Ядро записи и распознавания взято из открытого проекта по MIT: автор, лицензия и что взято в `THIRD_PARTY_NOTICES.md`, в приложении Настройки → О программе → «Лицензии открытого ПО». Чужое имя в коде, документах и интерфейсе не пишется: страж `scripts/check-brand.sh`, исключения с причиной в самом скрипте. Тот же страж не пропускает прежний ник владельца на GitHub (до 17.11.2026): ссылки только на `github.com/aidbeisembin`.
- Десктоп на Tauri 2: ядро на Rust (`frontend/src-tauri`, чужое), интерфейс на Next.js 14 + React 18. Свой слой интерфейса в `frontend/src/shade/` (ветка `shade`, префиксы `shade-` в классах, `[shade]` в журнале, `shade.` в ключах хранилищ).
- Идентичность: `identifier` `com.aidbeisembin.shade` (от него папка данных, хранилище окна и кеш), папки данных ядра `APP_DATA_DIR_NAME = "Shade"` и `RECORDINGS_DIR_NAME = "Shade"` (`src-tauri/src/config.rs`), ключи `localStorage` с префиксом `shade.` (`shade.theme`, `shade.lang` и др.; язык вкладки `shade.lang.tab` и язык заглушек `shade.lang.demo` в `sessionStorage`). Любая смена этих имён отрывает данные пользователя от приложения: делать её только вместе со скриптом переноса, как `scripts/migrate-from-aid.sh` (2026-11-14, переход с `io.github.katanana23.aid-meetings`) и `scripts/migrate-identifier.sh` (2026-11-17, переход с `io.github.katanana23.shade`), общий движок `scripts/migrate-lib.sh`. Репозиторий на GitHub `aidbeisembin/shade`.
- Основная и рабочая ветка `shade` (репозиторий самостоятельный с 17.11.2026, синхронизации с оригиналом нет). Подробнее: `docs/FORK.md`, реестр правок ядра `docs/isolation.md`, разведка интерфейса `docs/recon.md`.

## Границы
- `frontend/src-tauri` не менять. Исключение: строки идентичности в `config.rs` и `tauri.conf.json`, отдельным коммитом и по явной просьбе.
- Не менять имена и аргументы команд и событий Tauri, форматы данных, миграции, ключи `localStorage` и `IndexedDB`.
- Оригинальные файлы интерфейса не трогать. Допустимы тонкие переходники: `app/page.tsx`, `app/meeting-details/page.tsx`, `app/settings/page.tsx`, `app/layout.tsx`, `tailwind.config.js`. Оригиналы лежат рядом в `page-original.tsx`.
- `frontend/src/dev/mock-tauri` не менять без явной просьбы.

## Данные и секреты
- В репозитории никаких реальных встреч, записей, ключей и личных данных. Фикстуры только вымышленные (`src/dev/mock-tauri`).
- Секреты не печатать и не коммитить.

## Стиль
- Отчёты и объяснения на русском; термин при первом упоминании объяснять одной фразой.
- Без длинных тире, кавычки-ёлочки в русском тексте.
- Тексты интерфейса короткие и конкретные: что случилось и что сделать.

## Заглушки
- Интерфейс разрабатывать в браузере на заглушках: `cd frontend && pnpm dev`, затем `http://localhost:3118/?mock=full`.
- Сценарии: `full`, `long`, `empty`, `recording`, `error`, `onboarding`, `demo-en` (английский для снимков кейса) (`docs/case/mock.md`). Сценарии итога записи: [ui/recording-outcome.md](ui/recording-outcome.md#заглушки-для-разработки).

## Проверка в окне приложения
- Визуальные задачи (анимации, размытие, стекло, уведомления) в конце проверять в окне приложения: оно рисует WebKit, а заглушки обычно смотрят в Chromium, и `backdrop-filter`, `filter: blur` и их анимации в WebKit ведут себя иначе.
- Самый дешёвый путь: если `tauri dev` уже запущен, подменить dev-сервер на порту 3118 сервером из нужной ветки и перезагрузить окно, Rust не пересобирается. После проверки вернуть сервер, как был.
- Данные в окне настоящие: создавать и удалять только свои тестовые встречи, удалённое возвращать, в отчёте назвать, что осталось.

## Сборка Rust
- `pnpm tauri:dev` с нуля и `tauri build` запускать только когда без них не проверить: тяжело и долго.
- Кеш сборки общий у рабочих деревьев через `CARGO_TARGET_DIR` основной папки.

## Проверки
- После правок во `frontend`: `npx tsc --noEmit`, `pnpm check:contrast`, `pnpm check:i18n`, `pnpm test`, `pnpm build` (первые четыре подряд: `pnpm check`). Те же шаги на каждый PR в `shade` запускает `.github/workflows/shade-check.yml`.
- Название встречи (ядро): `CMAKE_DISABLE_FIND_PACKAGE_OpenSSL=TRUE cargo test -p shade --lib summary::title` (пометка `title.json`, запрет облаку, решение «писать или нет»). Интерфейс: `bun test src/shade/lib/meeting-title.test.ts src/shade/lib/title-core.test.ts src/shade/lib/title-backfill.test.ts` (входят в `pnpm test`). Карточка прохода по старым встречам без модели: `?titles=renamed|reverted|revert-failed`; живой проход в заглушке: `?mock=titles`, через минуту после загрузки (отметку `shade.titles.backfill` в localStorage стереть, чтобы повторить).
- Ядро записи и восстановления после сбоя: `CMAKE_DISABLE_FIND_PACKAGE_OpenSSL=TRUE cargo test -p shade --lib crash_recovery` (нужен `ffmpeg`; настоящий `kill -9` дочернего процесса в `kill9_*`, на настоящей копии папки: `SHADE_REAL_ROOT=… SHADE_REAL_FOLDER=… cargo test -p shade --lib crash_recovery::tests::real_copy -- --ignored --nocapture`). В CI это не идёт, проверка локальная, хвост вывода в PR. Нагрузка записи (память, процессор) на заглушке звука: `scripts/measure-recording-load.sh [секунды] [файл.csv]`.
- Замер схем распознавания на настоящей встрече (вручную, звук и текст только локально, наружу цифры): `SHADE_BENCH_DIR=<папка с meeting/audio.mp4, meeting/transcripts.json и models/ggml-large-v3-turbo-q5_0.bin> SHADE_BENCH_PARAKEET=<папка models Shade> CMAKE_DISABLE_FIND_PACKAGE_OpenSSL=TRUE cargo test -p shade --lib quality_bench::bench_real_meeting -- --ignored --nocapture` (далее `bench_whisper_live_ranges` и `bench_analyze`). Профиль `--release` в этом дереве не собирается (битые proc-macro библиотеки), идёт обычный. Результат и вывод: `docs/case/decisions.md`. Чистка текста и язык: `cargo test -p shade --lib transcript_quality retranscription`.
- Загрузка модели Parakeet (источник, SHA-256, повреждённый файл, недоступный источник, уже скачанная модель): `CMAKE_DISABLE_FIND_PACKAGE_OpenSSL=TRUE cargo test -p shade --lib parakeet_engine`. Идёт в CI задачей `core` на macOS вместе со сборкой ядра (там же скачивается и сверяется по SHA-256 ffmpeg из `build/ffmpeg.rs`).
- «Русский и английский» (язык куска из ru и en, деление по паузам, чистка, подсказка, дополнение короткого куска): `CMAKE_DISABLE_FIND_PACKAGE_OpenSSL=TRUE cargo test -p shade --lib -- audio::transcript_quality whisper_engine::ru_en` (идёт в CI). На настоящей модели (синтезированный звук, в репозиторий не кладётся): `frontend/src-tauri/tests/fixtures/ru-en/make.sh`, затем `SHADE_WHISPER_MODELS_DIR=<папка с ggml-large-v3-turbo.bin> SHADE_REQUIRE_WHISPER=1 CMAKE_DISABLE_FIND_PACKAGE_OpenSSL=TRUE cargo test -p shade --lib -- ru_en_tests --nocapture --test-threads=1` (имя модели: `SHADE_WHISPER_MODEL`, по умолчанию `large-v3-turbo`). В CI не идёт (модель 1,5 ГБ), вывод в PR.
- Замер «Русского и английского» до и после PR Б на своей записи (вручную; звук, текст и TSV только локально, наружу числа): `frontend/src-tauri/src/whisper_engine/ru_en_bench.rs`, в начале файла входы и пример. Главный: `SHADE_WHISPER_MODELS_DIR=<папка моделей Shade> SHADE_RUEN_BENCH_WAV=<запись.wav, 16 кГц> SHADE_RUEN_BENCH_OUT=/tmp/out.tsv SHADE_RUEN_BENCH_RULES=before,current CMAKE_DISABLE_FIND_PACKAGE_OpenSSL=TRUE cargo test -p shade --lib ru_en_bench::bench_ru_en_rules -- --ignored --nocapture` (`SHADE_RUEN_BENCH_RAW48`: нарезка по звуку 48 кГц, как в приложении; `SHADE_RUEN_BENCH_MANIFEST` вместо записи: куски FLEURS; правило `hybrid` с `SHADE_GIGAAM_MODEL_DIR`: русские отрезки на GigaAM). Около 15 минут на 36 минут записи на M4. В CI не идёт.
- Определитель «ru или en» и дополнение коротких кусков (звук из FLEURS, в репозиторий не кладётся): подготовка в `frontend/src-tauri/tests/fixtures/lang-guard/README.md`, затем `SHADE_LANG_BENCH=/tmp/ld-data/chunks/manifest.tsv SHADE_GUARD_MODELS_DIR=/tmp/ld-data/models CMAKE_DISABLE_FIND_PACKAGE_OpenSSL=TRUE cargo test -p shade --lib -- lang_guard_tests --nocapture` (точность tiny и base по длинам, цена на кусок; падает, если у `GUARD_MODEL` ниже 95 %) и `SHADE_PAD_BENCH=/tmp/ld-data/noise/manifest.tsv SHADE_WHISPER_MODELS_DIR=<папка с ggml-large-v3-turbo.bin> cargo test -p shade --lib -- pad_tests --nocapture` (около 20 минут на M4; `SHADE_PAD_PAUSE_STEP`: каждая N-я пауза, по умолчанию 2). Порог встречи без модели: `cargo test -p shade --lib -- whisper_engine::lang_guard` (идёт в CI).
- GigaAM и выбор движка: `SHADE_GIGAAM_MODEL_DIR=<папка с пятью файлами модели> CMAKE_DISABLE_FIND_PACKAGE_OpenSSL=TRUE cargo test -p shade --lib -- gigaam_engine audio::transcription::engine audio::retranscription shade_gigaam_tests`. Папка модели после установки: `~/Library/Application Support/<identifier>/models/gigaam/gigaam-v3-e2e-rnnt`; скачать отдельно: `SHADE_GIGAAM_MODELS_ROOT=<папка> cargo test -p shade --lib gigaam_engine::tests::fetch_pinned_model_for_ci -- --ignored` (модель ляжет в `<папка>/gigaam/gigaam-v3-e2e-rnnt`). Без `SHADE_GIGAAM_MODEL_DIR` сверка с эталоном пропускается, в CI (`SHADE_REQUIRE_GIGAAM=1`) падает. Эталон пересчитать: шапка `tests/fixtures/gigaam/reference.py` (onnx-asr 0.12.0, только CPU), вывод в `reference.json`.
- Сторож записи: `CMAKE_DISABLE_FIND_PACKAGE_OpenSSL=TRUE cargo test -p shade --lib -- audio::session_watch` (чистая логика, без звука и моделей). Замеры старта, стопа и часа записи на тишине (вручную, наружу только цифры): `SHADE_BENCH_MODELS="$HOME/Library/Application Support/com.aidbeisembin.shade/models" CMAKE_DISABLE_FIND_PACKAGE_OpenSSL=TRUE cargo test -p shade --lib start_stop_bench -- --ignored --nocapture --test-threads=1`. Карточки сторожа без записи: `?mock=recording&watch=ask|lost-mic|lost-system`, `?mock=full&watch=starting|start-failed|start-timeout|auto-stopped` (`lib/recording-watch.ts`). Время стадий живой записи пишется в журнал ядра строками `[START]` и `[STOP]`.
- Итоги и журнал работы: `CMAKE_DISABLE_FIND_PACKAGE_OpenSSL=TRUE cargo test -p shade --lib -- summary:: shade_diag` (идёт в CI). Прогон на живой встроенной модели (тексты `frontend/src-tauri/tests/fixtures/summary/`, вымышленные встречи из заглушек): `SHADE_SUMMARY_DATA="$HOME/Library/Application Support/com.aidbeisembin.shade" SHADE_LLAMA_HELPER=/Applications/Shade.app/Contents/MacOS/llama-helper cargo test -p shade --lib summary::service::repro_tests -- --ignored --nocapture --test-threads=1` (случаи через `SHADE_SUMMARY_CASES=ru2,en60,empty`, модель `SHADE_SUMMARY_MODEL`; строки `REPRO …`, 60 минут около 3 мин на M4). Сборку держать отдельно от прогона: вместе они не влезают в память. Журнал установленной сборки: `~/Library/Logs/com.aidbeisembin.shade/shade.log` (1 МБ, три файла), в «О программе» кнопка «Показать журнал»; текст встреч туда не пишется, сторож `shade_diag::tests::no_meeting_text_in_logs`.
- Скрипты переноса данных `scripts/migrate-from-aid.sh` и `scripts/migrate-identifier.sh`: тесты `bash scripts/test-migrate-from-aid.sh` и `bash scripts/test-migrate-identifier.sh` (подставной `HOME`, вымышленные данные), в CI задача `migrate-from-aid` той же проверки.
- Страж имён `bash scripts/check-brand.sh` (из корня): ищет имя исходного проекта и его автора (слова в начале скрипта) без учёта регистра в путях и содержимом файлов git; исключения файлами и строками-данными с причиной в скрипте. Его тест `bash scripts/test-check-brand.sh`. Оба в CI той же проверки.

## Git и отчёты
- Не коммитить и не пушить без просьбы. Не пушить в `shade` напрямую. PR не сливать самому.
- Без резервных копий файлов (`*-backup.tsx` и подобных): история есть в git.
- Отчёт о работе писать в описание PR по шаблону `.github/pull_request_template.md`. Файлы-самоотчёты (`*_DONE.md`, `*_REPORT.md` и подобные) не создавать.
- В `docs/case` только `mock.md`, `journal.md`, `metrics.md`, `decisions.md`.

## Вольт подробно
- Перед работой прочитать `00 NOW.md` (этап, следующий шаг, блокеры), файл проекта в `projects/` и правила `03 RULES.md`.
- После крупного шага обновить `00 NOW.md` и дописать `log/YYYY-MM-DD.md` (атомарно: временный файл, затем переименование). Решения добавлять строкой в `02 DECISIONS.md`.
- Если вольт недоступен (облачная сессия claude.ai/code): работать строго по промпту задачи, в ветке, сдавать pull request, отчёт (файлы, проверки, скриншоты, что не удалось) писать в описание PR, не сливать.
