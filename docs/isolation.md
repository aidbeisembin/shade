# Реестр правок ядра Shade

Ядро это всё, что не интерфейс: `frontend/src-tauri/**`, сборочные скрипты, `.github/workflows` (правило правок: [`FORK.md`](FORK.md), раздел 3). Здесь записана каждая правка ядра с файлом, строкой и причиной. Новая правка добавляется новым разделом в конец, номера существующих разделов не меняются: на них ссылаются другие документы.

Основа: код исходного проекта версии v0.4.1 (коммит `a2cb62e`, разведка 2026-10-06 в [`recon.md`](recon.md)) плюс патч идентичности. Номера строк указаны на момент правки и со временем могут сдвинуться.

Имена данных Shade и перенос со старых: [`FORK.md`](FORK.md), раздел 2.

---

## 1. Где приложение хранит данные

Почти все пути в Tauri 2 строятся от `identifier` из `tauri.conf.json`: на macOS `app_data_dir()` равен `~/Library/Application Support/<identifier>/`. Ядро исходного проекта местами собирало путь по зашитому имени, без учёта `identifier`; эти места патч идентичности перевёл на константы из `config.rs` (раздел 4).

| Ресурс | От чего зависит путь | Файл и строка | Состояние |
|---|---|---|---|
| **База SQLite** `meeting_minutes.sqlite` (+ `-wal`, `-shm`) и старая `meeting_minutes.db` | `app_data_dir()` → `identifier` | `frontend/src-tauri/src/database/manager.rs:46-67` (пути), `:35` (миграции), `:122-127`; `database/commands.rs:88-93`, `:228-250` | Свой `identifier`. Встречи, транскрипты, итоги и API-ключи провайдеров лежат в базе |
| **plugin-store**: `preferences.json`, `analytics.json`, `store.json`, `recording_preferences.json`, `onboarding-status.json` | Относительные имена в `app_data_dir()` → `identifier` | Интерфейс: `src/lib/recordingNotification.tsx`, `src/shade/pages/Recording.tsx` (секция записи и аналитика исходного интерфейса удалены). Ядро: `src-tauri/src/audio/recording_preferences.rs:100,148`, `src-tauri/src/api/api.rs:209`, `src-tauri/src/onboarding.rs:50,88,116,141` | Имена файлов не трогать |
| **Папка записей** (звук, `transcripts.json`, метаданные встречи) | `~/Movies/<RECORDINGS_DIR_NAME>`, от `identifier` не зависит. Если пользователь выбрал свою папку, путь берётся из `recording_preferences.json` | `src-tauri/src/audio/recording_preferences.rs:43-77`; имя в `src-tauri/src/config.rs` | `RECORDINGS_DIR_NAME = "Shade"` |
| **Временный WAV при остановке из трея** | `app_data_dir()` → `identifier` | `src-tauri/src/tray.rs:66,162` | Следует за `identifier` |
| **Папка своих шаблонов** | `dirs::data_dir()/<APP_DATA_DIR_NAME>/templates`, от `identifier` не зависит | `src-tauri/src/summary/templates/loader.rs:25-30`; имя в `src-tauri/src/config.rs` | `APP_DATA_DIR_NAME = "Shade"` |
| **Настройки уведомлений** `notifications.json` | `dirs::config_dir()/<APP_DATA_DIR_NAME>`, от `identifier` не зависит. На macOS `config_dir` и `data_dir` совпадают | `src-tauri/src/notifications/settings.rs:114-127` | `APP_DATA_DIR_NAME = "Shade"` |
| **Модели Whisper, Parakeet, GigaAM, встроенная LLM** | `app_data_dir()/models` → `identifier` (`models/parakeet`, `models/gigaam`, `models/summary`); запасной путь см. раздел 2 | `src-tauri/src/whisper_engine/commands.rs:15-32`, `parakeet_engine/commands.rs:15-19`, `gigaam_engine/commands.rs` (`gigaam_init`, та же папка, что у Parakeet), `summary/summary_engine/commands.rs:53`, `:363` | Код путей не менялся; `models/gigaam` новая папка (раздел 13) |
| **Логи** | Только stderr через `env_logger`, файла логов нет | `src-tauri/src/main.rs:10-11`; `src-tauri/src/console_utils/console_utils.rs` (`log stream --process Shade`) | Ничего |
| **Кэш WebView** | `~/Library/Caches/<identifier>/`, `~/Library/WebKit/<identifier>/` | Задаётся Tauri и WebKit | Свой `identifier` |
| **localStorage, sessionStorage, IndexedDB** окна | Хранилище WebKit по `identifier`; origin `tauri://localhost` | Например `src/contexts/ConfigContext.tsx`, `src/services/indexedDBService.ts:34` | Свой `identifier`. **Ключи и имя базы IndexedDB не переименовывать** (раздел 4, «Что сознательно не менялось») |
| **Трей и системные уведомления** | Центр уведомлений macOS регистрирует отправителя по bundle id; заголовки задаёт ядро | `src-tauri/src/tray.rs:23-27`; `src-tauri/src/notifications/types.rs:122-192`, `notifications/commands.rs:335,385` | Подсказка и заголовки через `APP_DISPLAY_NAME` / `APP_ERROR_TITLE` |
| **Единственный экземпляр** | Плагин `single-instance`, сокет `/tmp/<identifier с _ вместо . и ->_si.sock` | `src-tauri/src/lib.rs:452-463` | Свой `identifier` |
| **Схемы адресов (deep-link), автозапуск** | Не используются: плагинов `deep-link` и `autostart` нет | `src-tauri/Cargo.toml` (список плагинов) | Если понадобятся, давать свои имена |
| **Разрешения macOS** (микрофон, запись экрана, системный звук) | TCC хранит разрешения по bundle id и подписи; подпись ad-hoc (`signingIdentity: "-"`) | `src-tauri/Info.plist`, `src-tauri/entitlements.plist`, `tauri.conf.json` | Свой `identifier`. Ad-hoc подпись меняется при каждой сборке, macOS может спрашивать повторно |
| **Автообновление** | `plugins.updater` в `tauri.conf.json` | `src-tauri/tauri.conf.json` (`plugins.updater`, `bundle.createUpdaterArtifacts`); `src-tauri/src/lib.rs:469`; `src/hooks/useUpdateCheck.ts:20-46` | Адрес и ключ исходного проекта убраны (`endpoints: []`, `pubkey: ""`, `createUpdaterArtifacts: false`) |
| **Аналитика** | Старая удалена 17.11.2026 (раздел 10); с 23.11.2026 анонимная статистика окна через `aidbeisembin.com/shade/e` (`lib/stats.ts`). Старый `analytics.json` (plugin-store) у пользователей остаётся, его никто не читает | Нет | Нечего изолировать |

## 2. Модели: путь и запасной путь

Модели (Whisper, Parakeet, встроенная LLM) лежат в `~/Library/Application Support/com.aidbeisembin.shade/models/`, путь берётся из `app_data_dir()`, то есть от `identifier`. Код путей моделей не менялся.

В коде остался запасной путь: `dirs::data_dir()` плюс папка с именем исходного проекта плюс `models` (`whisper_engine/whisper_engine.rs:154`, `parakeet_engine/parakeet_engine.rs:294`, `summary/summary_engine/model_manager.rs:148`). Он срабатывает, только когда ядро не передало папку; в обычной работе не используется. Это путь данных, его не переименовывать.

Parakeet скачивается с Hugging Face (`istupakov/parakeet-tdt-0.6b-v*-onnx`, закреплённый коммит), у каждого файла в коде размер и SHA-256 (`parakeet_engine.rs`, `PARAKEET_V3_ARTIFACTS`, `PARAKEET_V2_ARTIFACTS`). Раздел 10.

## 3. Сосуществование с исходным приложением

Раньше Shade проверяли на работу рядом с исходным приложением на одном Mac: какие ресурсы стали бы общими при общем `identifier` и чем это грозило. Сжатое описание: [`FORK.md`](FORK.md), «История». Для Shade отсюда одно правило: `identifier` и имена папок данных менять только вместе со скриптом переноса (`FORK.md`, раздел 2).

---

## 4. Перечень правок патча идентичности

Коммит «chore(fork): isolate app identity». Номера строк указаны после патча.

| Файл | Строка | Было | Стало |
|---|---|---|---|
| `frontend/src-tauri/tauri.conf.json` | 3 | имя исходного проекта | `"productName": "Shade"` |
| `frontend/src-tauri/tauri.conf.json` | 5 | `identifier` исходного проекта | `"identifier": "com.aidbeisembin.shade"` (с 17.11.2026, раздел 11; до этого `io.github.katanana23.shade`) |
| `frontend/src-tauri/tauri.conf.json` | 15 | имя исходного проекта | `"title": "Shade"` |
| `frontend/src-tauri/tauri.conf.json` | 91 | `"createUpdaterArtifacts": true` | `"createUpdaterArtifacts": false` |
| `frontend/src-tauri/tauri.conf.json` | 115 | ключ исходного проекта | `"pubkey": ""` |
| `frontend/src-tauri/tauri.conf.json` | 116 | адрес `latest.json` в релизах исходного проекта на GitHub | `"endpoints": []` |
| `frontend/src-tauri/src/config.rs` | 38-61 (новый блок в конце файла) | блока не было | макрос `fork_app_name!()` = `"Shade"`; константы `APP_DISPLAY_NAME`, `APP_ERROR_TITLE`, `APP_DATA_DIR_NAME`, `RECORDINGS_DIR_NAME = "Shade"` |
| `frontend/src-tauri/src/tray.rs` | 26 | подсказка с именем исходного проекта | `.tooltip(crate::config::APP_DISPLAY_NAME)` |
| `frontend/src-tauri/src/notifications/types.rs` | 122, 129, 139, 149, 163, 174, 192 | заголовок с именем исходного проекта | `crate::config::APP_DISPLAY_NAME` |
| `frontend/src-tauri/src/notifications/types.rs` | 182 | заголовок ошибки с именем исходного проекта | `crate::config::APP_ERROR_TITLE` |
| `frontend/src-tauri/src/notifications/commands.rs` | 335, 385 | `let title =` имя исходного проекта | `let title = crate::config::APP_DISPLAY_NAME;` |
| `frontend/src-tauri/src/notifications/settings.rs` | 118 | `path.push(…)` с именем исходного проекта | `path.push(crate::config::APP_DATA_DIR_NAME);` |
| `frontend/src-tauri/src/summary/templates/loader.rs` | 27 | `path.push(…)` с именем исходного проекта | `path.push(crate::config::APP_DATA_DIR_NAME);` |
| `frontend/src-tauri/src/summary/templates/loader.rs` | 22-24 | комментарий с именем исходного проекта | комментарий с `<APP_DATA_DIR_NAME>` (заодно исправлен путь Linux: `dirs::data_dir()` это `~/.local/share`) |
| `frontend/src-tauri/src/summary/templates/mod.rs` | 34-36 | комментарий с именем исходного проекта | комментарий с `<APP_DATA_DIR_NAME>` |
| `frontend/src-tauri/src/audio/recording_preferences.rs` | 48, 53, 61, 66, 75 | `.join(…)` с папкой записей исходного проекта | `.join(crate::config::RECORDINGS_DIR_NAME)` |
| `frontend/src-tauri/src/audio/recording_preferences.rs` | 46, 59, 72 | комментарии с папкой записей исходного проекта | комментарии с `<RECORDINGS_DIR_NAME>` |

Логика не менялась: заменены только строковые литералы на константы и значения в конфиге.

17.11.2026 оставшиеся тексты и служебные имена с именем исходного проекта в ядре заменены на Shade (имя пакета в `Cargo.toml`, User-Agent при скачивании моделей, имя аудиотапа, префикс временных файлов, переменная окружения `SHADE_LLAMA_HELPER`, текст ошибки, `log stream`). На пути данных это не влияет.

### Где менять название

Одним коммитом в двух местах (в Rust нельзя прочитать `tauri.conf.json` на этапе компиляции без новой логики):

1. `frontend/src-tauri/src/config.rs`: литерал в `fork_app_name!` и, если нужно, `RECORDINGS_DIR_NAME`.
2. `frontend/src-tauri/tauri.conf.json`: `productName` (строка 3) и `app.windows[0].title` (строка 15).

`identifier`, `APP_DATA_DIR_NAME` и `RECORDINGS_DIR_NAME` без скрипта переноса не менять: пользователь потеряет доступ к своим данным, шаблонам и папке записей (старые файлы останутся на диске).

### Что сознательно не менялось

- **Технические ключи хранилищ окна** с именем исходного проекта: ключ ширины панели транскрипта (компонент удалён 2026-12-23 вместе с исходным интерфейсом, у прежних пользователей ключ остался и не стирается), имя базы IndexedDB с резервной копией транскрипта (`src/services/indexedDBService.ts:34`). Переименование потеряло бы данные.
- **Пути старой базы Homebrew** с именем исходного проекта (`src/contexts/OnboardingContext.tsx:180`): это адреса, где лежит база прежней установки, их нельзя менять.
- **Запасной путь моделей**: раздел 2.
- Права в `capabilities` (`updater:default`, `process:default`). Проверка обновлений падает с ошибкой «нет адресов», ошибка тихо глотается в `useUpdateCheck.ts:41-43`.

### Как проверить, что данные на своих местах

1. `ls ~/Library/Application\ Support/` → есть `com.aidbeisembin.shade/` и, после первого сохранения шаблона или настроек уведомлений, `Shade/`.
2. Сделать запись → файлы в `~/Movies/Shade/`.

## 5. Правки ядра сверх патча идентичности (запись, восстановление, сохранение)

Разрешение владельца: только в части записи, восстановления и сохранения; форматы существующих данных не менялись (`metadata.json`, `transcripts.json`, имена `audio_chunk_NNN.mp4`, `audio.mp4`, схема базы). Коммит `fix(core): восстановление встречи после сбоя`.

| Файл | Что | Зачем |
|---|---|---|
| `frontend/src-tauri/src/crash_recovery/` (новый модуль) | Восстановление прерванных записей при запуске: команда `recover_interrupted_meetings`, разбор обрезанного `transcripts.json`, проверка и склейка кусков (`media.rs`), надёжная запись файла (`fsio.rs`), тесты | Встреча 16.11 не попала в список, потому что строка в базе создаётся только при «Остановить» |
| `frontend/src-tauri/src/lib.rs` | `pub mod crash_recovery;` (стр. 43), команда в `generate_handler!` (стр. 713) | Подключение модуля |
| `frontend/src-tauri/src/audio/recording_saver.rs` | `write_metadata` и `write_transcripts_json` пишут через `fsio::write_atomic` (временный файл, fsync, rename, fsync папки; те же имена `.metadata.json.tmp`, `.transcripts.json.tmp`) | Без fsync после жёсткого выключения мог остаться пустой или обрезанный файл под настоящим именем |
| `frontend/src-tauri/src/audio/incremental_saver.rs` | Кусок звука 30 с → `CHECKPOINT_SECONDS = 10`; кусок кодируется в `audio_chunk_NNN.mp4.part`, fsync, затем rename | Потеря при сбое до 10 с вместо 30 с; кусок под настоящим именем всегда целый |
| `frontend/src-tauri/src/audio/checkpoint_merge.rs` (новый), `incremental_saver.rs` (`merge_checkpoints`, `recover_audio_from_checkpoints`), `crash_recovery/media.rs` | Склейка кусков в `audio.mp4` без сдвига времени: каждый кусок декодируется и обрезается по своему edit list, весь звук кодируется один раз (`aac_at` на macOS, запасной `aac`), итог через `audio.mp4.part` и rename. Формат файла и имена прежние, сигнатуры команд те же. 2026-12-05 | Склейка `-c copy` оставляла служебные отсчёты AAC каждого куска внутри файла: +40 мс на кусок 10,2 с (0,39 %), к концу 36-минутной встречи звук отставал от реплик на 8,5 с, а WebKit обрезал конец |

Не менялось (кроме склейки, строка выше): `finalize`, `recover_audio_from_checkpoints` и остальные команды оригинала; старое окно «восстановить?» (IndexedDB) в Shade не было подключено и удалено 2026-12-23 вместе с исходным интерфейсом.

## 6. Правки ядра: распознавание речи и его настройки

Разрешение владельца 2026-11-16: только в части распознавания и его настроек. Форматы данных не менялись (схема базы, `transcripts.json`, `metadata.json`, имена и аргументы существующих команд и событий). Добавлена одна команда, `set_vocabulary_hint`, и один необязательный код ошибки.

| Файл | Что | Зачем |
|---|---|---|
| `src-tauri/src/audio/transcript_quality.rs` (новый) | Чистые функции: убрать служебные метки `<unk>`, оценить язык реплики, решить «в текст встречи или нет», пометить подозрительные, написание слов словаря, подсказка Whisper, список «галлюцинаций». Тесты по таблице случаев | Parakeet писал польские и английские обрывки и `<unk>` внутри слов |
| `src-tauri/src/audio/quality_bench.rs` (новый, только тесты, `#[ignore]`) | Замер схем на настоящей встрече; на экран только цифры | Выбор схемы по цифрам |
| `src-tauri/src/whisper_engine/whisper_engine.rs` | `transcribe_audio_with_prompt`: то же, что `transcribe_audio_with_confidence`, плюс необязательная подсказка (`initial_prompt`); прежняя функция вызывает новую без подсказки | Whisper получает «Частые слова» |
| `src-tauri/src/audio/transcription/worker.rs`, `whisper_provider.rs` | Живая запись: язык и подсказка из настроек, чистка текста каждого куска перед событием `transcript-update` (`finalize_live`) | Чужие языки и `<unk>` не попадают в текст встречи |
| `src-tauri/src/audio/retranscription.rs` | (2026-11-17 убрано из интерфейса, 2026-11-29 вернулось с выбором варианта, раздел 13) Язык и подсказка из настроек, чистка, не заменять текст пустым результатом, замена текста вынесена в `replace_transcripts` (та же транзакция), код ошибки `model-missing:<имя>`, копия прежнего текста `transcripts.previous.json` рядом с записью (новый необязательный файл), тесты | «Распознать заново» |
| `src-tauri/src/audio/import.rs` | Чистка текста импортированной записи (`finalize_batch`) | `<unk>` не должен попадать ни одним путём |
| `src-tauri/src/lib.rs` | Команда `set_vocabulary_hint`; язык и слова лежат в `RECOGNITION_PREFS` (чистая логика `RecognitionPrefs` в `transcript_quality.rs`, с тестом): изменённые во время записи откладываются до следующей (`apply_pending_recognition_prefs`); `get_language_setting_now`, `get_vocabulary_setting_now` | Смена языка во время записи применяется со следующей встречи |
| `src-tauri/src/audio/recording_commands.rs` | `is_recording_sync`; `finalize_recording_start` применяет отложенные язык и слова | То же |


## 7. Правки ядра: иконка в строке меню macOS

Разрешение владельца 2026-11-16: только иконка трея. Команды и события Tauri, форматы данных не менялись. Коммит `fix(core): иконка трея macOS однотонная`.

| Файл | Что | Зачем |
|---|---|---|
| `src-tauri/src/tray.rs` | На macOS иконка трея: `Image::new` из `icons/tray-template.rgba` и `icon_as_template(true)`. На других ОС прежняя иконка приложения | Лаймовый квадрат выбивался среди однотонных иконок строки меню. Template image система красит сама под светлую и тёмную строку меню |
| `src-tauri/icons/tray-template.rgba` (новый) | 64x64, сырые байты RGBA: чёрный силуэт логотипа, глаза и искра прозрачные, фона нет. Сырой формат, потому что `Image::from_bytes` требует feature `image-png`, а `Cargo.toml` не менялся | Источник иконки трея |
| `src-tauri/icons/tray-template.png` (новый) | То же для просмотра, в сборку не входит | Посмотреть, что получилось |
| `scripts/make-tray-icon.swift` (новый) | Пересборка обоих файлов из `frontend/public/brand/shade.svg`: `swift scripts/make-tray-icon.swift` | Смена логотипа не требует ручной работы |

## 8. Правки ядра: название встречи по сути разговора

Разрешение владельца 2026-11-16: только в части генерации названия. Схема базы, форматы данных, имена и аргументы существующих команд и событий не менялись; название пишется в существующее поле `meetings.title`. Добавлены четыре команды и необязательный файл `title.json` в папке встречи. Коммит `fix(core): название встречи по сути разговора…`.

| Файл | Что | Зачем |
|---|---|---|
| `src-tauri/src/summary/title.rs` (новый) | `api_generate_title_text`: один короткий запрос к провайдеру итогов (облако только с `allow_cloud`, иначе отказ `cloud-not-allowed` до сети; таймаут 90 с); `api_set_auto_title(ожидаемое, новое, override_manual)` (`override_manual` с 2026-11-17 интерфейс не передаёт: «Придумать заново» убрано, параметр оставлен, ядро не менялось): запись с проверкой (пометка `manual`, название изменилось за время запроса); `api_mark_title_manual`, `api_get_title_origin`; файл `title.json` `{origin: manual или auto, at}` атомарной записью рядом с `recovered.json`. Тесты: `cargo test -p shade --lib summary::title` | Ручное название главнее; облако только по нажатию |
| `src-tauri/src/summary/mod.rs`, `lib.rs` | Подключение модуля, регистрация четырёх команд | |
| `src-tauri/src/summary/service.rs` | Убрано переименование встречи по заголовку `# …` из текста итогов после «Подвести итоги» | Оно писало поверх названия, заданного человеком; название теперь придумывает отдельный запрос |

## 9. Правки ядра: домен отзывов в CSP

Разрешение владельца 2026-11-16 (задача «обратная связь»): только один домен в правах окна на сеть. Команды, события, плагины, `Cargo.toml` и capabilities не менялись. Коммит `chore(fork): домен отзывов в CSP connect-src`.

| Файл | Что | Зачем |
|---|---|---|
| `src-tauri/tauri.conf.json` | В `app.security.csp.connect-src` добавлен `https://meetily-tau.vercel.app` | Окно отправляет отзыв обычным `fetch` в функцию `api/feedback` проекта Vercel «shade» (продакшен-домен проекта). Плагина `http` в ядре нет, поэтому запрос идёт из окна, и без строки CSP его блокирует WebView. Если домен проекта сменится, менять здесь и `FEEDBACK_URLS` в `src/shade/lib/feedback/send.ts` (`docs/ui/feedback.md`). С 17.11.2026 доменов два, раздел 10 |

## 10. Правки ядра: без инфраструктуры исходного проекта

Разрешение владельца 2026-11-17: источники загрузки, удаление аналитики, сборка. Форматы и пути пользовательских данных не менялись; удалены только команды аналитики. Решение и причины: `docs/case/decisions.md`, 2026-11-17. Коммиты `fix(core): …` этой ветки.

| Файл | Что | Зачем |
|---|---|---|
| `src-tauri/src/parakeet_engine/parakeet_engine.rs` | Источник v3 на Hugging Face (закреплённый коммит); `ArtifactSpec.sha256` у каждого файла v2 и v3; сумма считается после скачивания и у файла нужного размера, найденного во время загрузки; неверная: файл удаляется и качается заново один раз, затем ошибка. Обзор моделей по-прежнему по размерам. Тесты: `cargo test -p shade --lib parakeet_engine` | Сервер исходного проекта может пропасть; файл с неверной суммой не должен стать моделью |
| `src-tauri/build/ffmpeg.rs` | Адрес, SHA-256 архива и бинарника для каждой платформы (сборки Мартина Ридля, Windows: Gyan); кэш берётся только при совпадении суммы; поддержка `.tar.xz` убрана (все архивы `.zip`) | Релизы чужого репозитория могут пропасть или поменяться |
| `src-tauri/Cargo.toml` | Удалён `posthog-rs`; `sha2` в зависимостях приложения (уже был в сборочных); из сборочных удалены `tar`, `xz2` | Аналитики нет; суммы моделей |
| `src-tauri/src/analytics/` (удалён), `src-tauri/src/lib.rs` | Модуль и 25 команд `init_analytics`, `track_*`, `is_analytics_enabled` и др. сняты с регистрации | Shade не собирает статистику |
| `src-tauri/src/audio/recording_commands.rs` | Убран блок «Step 3.5»: сбор длительностей и устройств и `track_meeting_ended` при остановке | То же |
| `src-tauri/src/lib_old_complex.rs` (удалён) | Мёртвый файл, не подключался ни одним `mod`; в нём был адрес PostHog | Чистота |
| `src-tauri/tauri.conf.json` | `connect-src`: `https://aidbeisembin.com` (основной адрес отзывов) рядом с прежним доменом Vercel | Основной адрес на домене владельца, прежний запасной |

## 11. Правки ядра: идентификатор `com.aidbeisembin.shade`

Разрешение владельца 2026-11-17: только `identifier` в `tauri.conf.json`, поле `repository` в `Cargo.toml` и комментарии с путями. Команды, события, форматы данных, миграции базы и ключи хранилищ не менялись. Коммит `fix(core): идентификатор com.aidbeisembin.shade`.

| Файл | Что | Зачем |
|---|---|---|
| `src-tauri/tauri.conf.json` | `identifier`: `io.github.katanana23.shade` → `com.aidbeisembin.shade` | Перевёрнутый домен владельца `aidbeisembin.com`. Прежний ник GitHub освобождён и может достаться кому угодно |
| `src-tauri/src/config.rs` | Комментарий у констант папок данных: ссылка на `scripts/migrate-identifier.sh` | Смена `identifier` отрывает данные; перенос внешним скриптом |
| `src-tauri/src/audio/quality_bench.rs` | Путь к моделям в комментарии с примером запуска | Папка данных теперь по новому `identifier` |
| `src-tauri/Cargo.toml` | `repository` → `https://github.com/aidbeisembin/shade` | Новый ник GitHub (коммит со ссылками) |

Вместе с `identifier` переезжают папки `~/Library/Application Support/<identifier>`, `Caches/<identifier>`, `WebKit/<identifier>` (localStorage окна), а также, если есть, `Logs`, `HTTPStorages`, `Saved Application State`, `Preferences/<identifier>.plist`. Перенос: `scripts/migrate-identifier.sh` (`docs/FORK.md`, раздел 2). Совместимости со старым `identifier` в коде нет. Разрешения macOS (микрофон, звук системы) привязаны к bundle id: их нужно дать заново.

Проверка CI: в задании `migrate-from-aid` добавлен шаг `bash scripts/test-migrate-identifier.sh` (`.github/workflows/shade-check.yml`).

## 12. Правки ядра: потолок длины живого куска речи

Разрешение владельца 2026-11-22: только нарезка речи на куски для распознавания (модуль VAD и его параметры). Команды и события Tauri, форматы данных, миграции, ключи хранилищ, запись звука в файл не менялись. Коммит `fix(core): потолок длины живого куска речи`.

Причина: живая запись режется на куски по паузе от 500 мс, текст куска приходит только после паузы. По логу владельца из 2 230 кусков каждый десятый длиннее 14 с, самый длинный 131 с; всё это время лента пустая (разбор в PR #68).

| Файл | Что | Зачем |
|---|---|---|
| `src-tauri/src/audio/vad.rs` | Константы `LIVE_SOFT_MAX_PIECE_MS` = 6 000, `LIVE_HARD_MAX_PIECE_MS` = 8 000, `LIVE_QUIET_RATIO`, `LIVE_MIN_TAIL_SPEECH_MS` в начале файла; `LiveLimits` (`DEFAULT`: досрочно по микропаузе от 150 мс); `choose_cut` (где резать); `with_live_limits`, `consider_live_cut`, `emit_forced_piece` в `ContinuousVadProcessor`; хвост разрезанной фразы в `SpeechEnd` и в `flush()` | Речь без паузы закрывается в куски: после 6 с сразу в микропаузе (Silero не слышит речи 150 мс и дольше, но меньше паузы 500 мс, которая и так закрывает кусок), иначе на 8 с в самом тихом месте между 6 и 8 с (громкость сглажена по 90 мс), а если тихого места нет, ровно на 8 с. Досрочно по одному провалу громкости не режется: смычка перед «п», «т», «к» внутри слова так же тиха (замер в PR). Куски вырезаются из буфера Silero подряд, без нахлёста и без дыр: таймкоды монотонны, звук не повторяется. Хвост после последнего разреза, где одна тишина, не отправляется |
| `src-tauri/src/audio/pipeline.rs` | `.with_live_limits(LiveLimits::DEFAULT)` у живого VAD; комментарии; тест `test_live_pieces_are_bounded` | Потолок только у живой записи. Импорт и «Распознать заново» (`import.rs`, `retranscription.rs`) режут по-старому, по паузе 2 с |
| `src-tauri/src/audio/vad_bench.rs` (новый, только тесты, `#[ignore]`), `src-tauri/src/audio/mod.rs` | Ручной замер вариантов нарезки на Parakeet и замер часа записи | Цифры до и после в PR; запуск описан в начале файла |
| `.github/workflows/shade-check.yml` | Шаг `cargo test -p shade --lib -- audio::vad audio::pipeline::tests` в задаче `core` | Таблица случаев проверяется в CI |

Тесты (`cargo test -p shade --lib -- audio::vad audio::pipeline::tests`): речь с паузами как раньше (`live_limits_keep_paused_speech_unchanged`), 30 с без пауз не длиннее жёсткого порога и без потерь звука (`continuous_speech_is_cut_within_hard_limit`), тишина и шум без кусков (`live_limits_silence_gives_no_pieces`, `live_limits_noise_gives_no_pieces`), остановка посреди речи (`stop_during_continuous_speech_keeps_last_piece`), таймкоды (`live_piece_timestamps_are_monotonic`), выбор места разреза (`choose_cut_*`), первый разрез в микропаузе вскоре после 6 с (`first_cut_comes_soon_after_soft_limit`). Для речи без пауз тесты берут синтетический «лепет» из слогов: простой тон Silero перестаёт считать речью через ~1 с.

Память: Silero держит фразу в своём буфере до паузы, как и раньше; разрез его не очищает (`take_until` в silero-rs ломает конец фразы). Час речи совсем без пауз держит в буфере до ~230 МБ, так было и до правки.

## 13. Правки ядра: движок GigaAM и выбор движка по языку встреч

Разрешение владельца 2026-11-29 (задача релиза 0.5.0-beta.5): новый модуль движка, выбор движка, новые команды и события для него. Существующие команды и события, форматы данных, миграции, ключи хранилищ, идентификаторы приложения не менялись. Новое значение `transcript_settings.provider` = `gigaam` (модель `gigaam-v3-e2e-rnnt`) ложится в существующую строку настроек: схема та же. Разбор и замеры в PR #75, решение: [`case/decisions.md`](case/decisions.md), 2026-11-29.

| Файл | Что | Зачем |
|---|---|---|
| `src-tauri/src/gigaam_engine/` (новый модуль) | `model.rs`: признаки звука как у эталона (STFT без центрирования, окно Ханна и мел-фильтры с округлением до bfloat16, log), кодировщик, жадный RNN-T (не больше 3 знаков на кадр), сборка текста из словаря; кусок длиннее 25 с режется в самом тихом месте последних 5 с, а не падает. `mod.rs`: каталог (5 файлов, точные размеры и SHA-256, Hugging Face на коммите `322c3b29`). `commands.rs`: команды `gigaam_init`, `gigaam_get_available_models`, `gigaam_has_available_models`, `gigaam_download_model`, `gigaam_cancel_download`, `gigaam_delete_corrupted_model`; события `gigaam-model-download-progress` / `-complete` / `-error` (формат как у Parakeet); причина неготовности `GigaamNotReady` (`missing`, `downloading`, `damaged`, `load_failed`). `tests.rs` и `tests/fixtures/gigaam/` (4 отрывка LibriVox, эталон `reference.py` на onnx-asr 0.12.0) | Третий движок: русский с пунктуацией, втрое быстрее Whisper |
| `src-tauri/src/parakeet_engine/parakeet_engine.rs`, `mod.rs`, `commands.rs` | Загрузчик и жизненный цикл модели обобщены: `OnnxEngine<M: OnnxAsrModel>`, `ParakeetEngine` теперь его псевдоним; `ArtifactSpec`, `ModelSpec` публичные; `get_models_directory` `pub(crate)`. Поведение Parakeet то же, все его 17 тестов без правок | Докачка, суммы, отмена, прогресс у GigaAM те же, что у Parakeet |
| `src-tauri/src/audio/transcription/engine.rs` | `EngineKind`; движок живой записи выбирается при проверке перед стартом и держится до остановки (`live_engine_kind`). GigaAM не готова: запись идёт на Whisper (Turbo или любая скачанная), иначе на Parakeet, событие `transcription-engine-fallback` (`from`, `to`, `kind`, `reason`); ни одного движка: ошибка с причиной GigaAM. Чистая функция `choose_gigaam_or_fallback`, тесты | «Не скачана или повреждена: запись на прежнем движке, человек видит причину» |
| `src-tauri/src/audio/transcription/worker.rs` | Ветка GigaAM рядом с Parakeet; в журнал число знаков, не текст | Распознавание кусков живой записи |
| `src-tauri/src/audio/common.rs`, `recording_commands.rs` | `unload_engine(kind)` для всех трёх движков: модель выгружается после остановки и после пакетной задачи (если не идёт запись), как Whisper; `get_or_init_gigaam_for_batch` (не скачана или повреждена: `model-missing:gigaam-v3-e2e-rnnt (причина)`) | Память; понятная ошибка в «Распознать заново» |
| `src-tauri/src/audio/retranscription.rs`, `import.rs` | Провайдер `gigaam` в пакетной работе; уверенность 0,9 как у Parakeet. Частые слова и чистка (`finalize_text`, `finalize_batch`) те же для любого движка | «Распознать заново» и импорт на GigaAM |
| `src-tauri/src/database/repositories/setting.rs` | Строка `gigaam` в `save_transcript_api_key` и `get_transcript_api_key` (ключ API не нужен, как у Parakeet); тест `shade_gigaam_tests` | Без неё `api_get_transcript_config` падал на «Invalid provider: gigaam», интерфейс показывал Parakeet по умолчанию, а проверка перед записью искала его модель. Найдено в окне сборки |
| `src-tauri/src/lib.rs` | `pub mod gigaam_engine;`, команды в `generate_handler!`, `gigaam_init` при запуске | Подключение |
| `frontend/src/lib/transcription-model-readiness.ts` (файл интерфейса оригинала) | Строка `gigaam` в таблице команд готовности | Без неё оригинальный `useRecordingStart` не даёт записывать с провайдером `gigaam` («Unsupported transcription provider»). Обходы и вопрос владельцу: PR #75 |
| `.github/workflows/shade-check.yml` | В задаче `core`: кэш модели по коммиту, загрузка штатным загрузчиком (`fetch_pinned_model_for_ci`, `--ignored`), тесты `gigaam_engine`, `audio::transcription::engine`, `audio::retranscription`, `shade_gigaam_tests` с `SHADE_REQUIRE_GIGAAM=1` | Расхождение с эталоном onnx-asr краснит CI |

Тесты (`SHADE_GIGAAM_MODEL_DIR=<папка модели> cargo test -p shade --lib -- gigaam_engine audio::transcription::engine`): сверка текста с onnx-asr на 4 записях (`matches_onnx_asr_reference_on_open_recordings`), признаки звука против эталона (`features_match_reference_preprocessor`, ловит пропуск округления bfloat16), 26 с подряд без отказа (`piece_longer_than_25_seconds_is_split_not_failed`), разрез в тишине и без пауз (`long_audio_is_split_without_gaps_and_at_silence`, `very_long_audio_without_pauses_still_splits`), жадный RNN-T (`greedy_*`), нет модели, файл короче на байт, ядро не загрузило модель (`missing_model_*`, `damaged_file_*`, `core_failure_on_load_*`), можно ли записывать (`recording_is_possible_on_gigaam_or_any_fallback_engine`), выбор замены (`engine::tests::*`). Без `SHADE_GIGAAM_MODEL_DIR` два теста с настоящей моделью пропускаются с сообщением, в CI падают.

## 14. Правки ядра: «Русский и английский»

Разрешение владельца 2026-11-30 (в пределах раздела 13): выбор языка куска для нового варианта языка встреч. Команды, события, форматы данных, миграции и ключи не менялись; новое только значение `ru-en` у прежнего `primaryLanguage`.

| Файл | Что | Зачем |
|---|---|---|
| `src-tauri/src/whisper_engine/ru_en.rs` (новый) | Деление куска по паузам, язык части из `ru` и `en` (`lang_detect`), окно кодировщика по длине части | Язык каждой фразы, без потери меньшей части |
| `src-tauri/src/whisper_engine/ru_en_tests.rs` (новый, только тесты) | Случаи на настоящей модели, замер цены; без модели пропускаются | Таблица случаев PR |
| `src-tauri/src/whisper_engine/whisper_engine.rs` | `transcribe_audio_with_vocabulary`; общая часть разделена на `transcribe_with_prompt_for` и `transcribe_once` (код оригинала); `ru-en` разбирается до `set_language`; `pad_short_piece` для кусков короче секунды | `ru-en` не доходит до whisper.cpp; слово в один слог не пропадает |
| `src-tauri/src/whisper_engine/mod.rs` | `pub mod ru_en;`, модуль тестов | Подключение |
| `src-tauri/src/audio/transcript_quality.rs` | `RU_EN`, `MeetingLang::RuEn`, `WhisperLang`, `pick_ru_en`, `chunk_prompt`, правило чистки для `RuEn` | Явный случай вместо «незнакомый код как есть» |
| `src-tauri/src/audio/transcription/worker.rs`, `whisper_provider.rs`, `audio/retranscription.rs` | Подсказку «Частых слов» строит движок (`transcribe_audio_with_vocabulary`) | Подсказка под язык части |
| `.github/workflows/shade-check.yml` | Шаг `cargo test -p shade --lib -- audio::transcript_quality whisper_engine::ru_en` | Чистые случаи в CI |

Тесты на модели (`ru_en_tests`) идут локально: `docs/dev.md`.

## 15. Правки ядра: языки встреч, определитель английского на GigaAM

Разрешение владельца 2026-11-30 (в прежних пределах): определитель «ru или en» для записи на GigaAM, возврат прежнего текста, правило дополнения коротких кусков. Прежние команды, события, форматы данных, миграции и ключи не менялись; добавлены две команды.

| Файл | Что | Зачем |
|---|---|---|
| `src-tauri/src/whisper_engine/lang_guard.rs` (новый) | Whisper tiny (`GUARD_MODEL`) только определяет язык куска (`lang_detect`, окно кодировщика по длине); ответ `Ru`/`En`/`Unsure` при уверенности 0,8, куски короче 1,5 с не судятся; счёт за запись и порог встречи (`EN_MIN_SECONDS` 20 с, `EN_MIN_CHUNKS` 3, `EN_MIN_SHARE` 3 %); новая команда `lang_guard_english_heard`. Нет модели или не загрузилась: английский не проверяется, запись идёт как раньше | «Услышан английский» после записи на GigaAM |
| `src-tauri/src/whisper_engine/lang_guard_tests.rs`, `pad_tests.rs` (новые, только тесты) | Замеры на открытых записях FLEURS: точность и цена tiny и base, выдуманные фразы на шуме при трёх правилах дополнения; без данных пропускаются | Выбор модели и правила, цифры в PR |
| `src-tauri/src/audio/transcription/worker.rs` | Счёт обнуляется в начале записи; кусок с текстом GigaAM уходит определителю (`spawn_blocking`, после текста, текст не ждёт) | Только живая запись на GigaAM |
| `src-tauri/src/audio/retranscription.rs` | Чтение файла текста обоих видов (`parse_transcript_file`), `restore_previous_transcript` и новая команда `restore_previous_transcript_command`: текст из `transcripts.previous.json` в базу и файл, заменённый текст уходит в previous (удаления нет); во время перераспознавания отказ | «Вернуть» после автоматического перераспознавания |
| `src-tauri/src/whisper_engine/whisper_engine.rs` | `PadPolicy`, `PAD_POLICY = IfSpeech`: кусок короче 1,2 с дополняется тишиной, только если VAD слышит в нём речь от 250 мс (`vad_hears_speech`; ошибка VAD: дополняется). Тест User-Agent сравнивал строку в нижнем регистре с «Shade/»: исправлен | Замер: дополнение пауз давало выдуманные фразы |
| `src-tauri/src/whisper_engine/ru_en.rs`, `commands.rs`, `mod.rs`, `lib.rs` | `shrink_encoder` и `models_directory` открыты внутри пакета; модули; две команды в списке | Подключение |
| `.github/workflows/shade-check.yml` | В шаг «Русский и английский» добавлен `whisper_engine::lang_guard` | Чистые случаи порога в CI |

Замеры на модели идут локально: `docs/dev.md`.


## 16. Правки ядра: «Русский и английский» без выдумок, понижение частоты живого VAD

Разрешение владельца 2026-12-04 (задача PR Б): правки в `frontend/src-tauri`. Команды и события Tauri, форматы данных, миграции, ключи хранилищ и запись звука в файл не менялись. Решение и замеры: `docs/case/decisions.md`, «“Русский и английский” без выдумок».

| Файл | Что | Зачем |
|---|---|---|
| `src-tauri/src/audio/transcript_quality.rs` | `choose_ru_en` (английский при доле `en` от 0,8, самой вероятности `en` от 0,5 и части от 1 с; при свежей опоре английского как до PR Б: больший из двух), `needs_russian_opinion` (английский отрезок до 6 слов), `EnglishContext` (опора: английская фраза от 7 слов, действует 20 кусков и 5 минут; при опоре правила прежние, второго мнения нет), `latin_share`, `keep_short_english` (без опоры: русский вариант латиницей: английский; кириллицей: русский; одно слово: русский), `part_fate` (речи меньше 250 мс при тексте меньше 6 слов: тишина; средняя вероятность токенов ниже 0,3: неуверенный), `RuEnRules` и `RU_EN_RULES_OVERRIDE` (прежние правила только в замере «до»); `pick_ru_en` осталось для замера | Выдуманные английские реплики не доходят до базы |
| `src-tauri/src/whisper_engine/ru_en.rs` | `PartSignal`, `ru_en_signal`, `detect_two_step` (узкое окно, кандидат в английский перепроверяется полным окном 30 с), `PlanRun`, `plan` (с флагом опоры) | Узкое окно на коротких кусках встречи тянуло к английскому |
| `src-tauri/src/whisper_engine/whisper_engine.rs` | `transcribe_ru_en_report` (опора английского общая на движок, `english_context_next_piece`, `english_context_note`; второе мнение по-русски, отсев тишины у части внутри большего куска (`whole_piece`: целый кусок VAD уже признал речью) и неуверенного текста, в журнал только числа), `transcribe_once_full` (средняя вероятность токенов текста), `vad_speech_ms`, `PieceResult`, `RunReport`; открытые сигнатуры прежние | Один путь для живой записи, импорта и «Распознать заново» |
| `src-tauri/src/audio/vad.rs` | `StreamResampler` (rubato `FftFixedIn`, состояние между вызовами, своя задержка вычитается, выход в пределах ±1), его берёт `ContinuousVadProcessor` при входе не 16 кГц; прежний `resample_to_16k` остался запасным | Прежнее понижение (среднее по 5 отсчётам и линейная интерполяция) пропускало полосу выше 8 кГц: Silero находил на 18 % меньше речи, в тексте были дыры. Задевает только живую запись: импорт и «Распознать заново» подают 16 кГц |
| `src-tauri/src/whisper_engine/ru_en_bench.rs` (новый, только тесты, `#[ignore]`), `mod.rs` | Замеры PR Б: правила до и после, сигналы языка, окно, VAD, чистка, tiny | Цифры в PR, запуск в `docs/dev.md` |
| `src-tauri/src/whisper_engine/ru_en_tests.rs` | Случай «одно английское слово»: язык `ru`, слово латиницей на месте; комментарий о тишине | Правило изменилось |
| `.github/workflows/shade-check.yml` | Комментарий шага VAD | Новые случаи идут в том же шаге |

Отказы: VAD не посчитал речь в части: часть считается речью (тишиной не отбрасывается); русский вариант не распознался или без букв: остаётся английский; понижатель частоты не создался или сбился: запись идёт через прежний (хуже, но без потерь), в журнал; хвост понижателя при остановке не прочитан: последние 21 мс не проверяются на речь, в журнал.

Тесты: `cargo test -p shade --lib -- audio::transcript_quality whisper_engine::ru_en whisper_engine::whisper_engine::tests audio::vad` (идут в CI): выбор языка с запасом и длиной части (`ru_en_choice_needs_margin_and_length`), короткий английский по письменности русского варианта (`short_english_stays_when_russian_decode_is_latin`), кому второе мнение (`russian_opinion_for_short_english`), опора английского (`english_context_lasts_twenty_pieces_and_five_minutes`), тишина и неуверенный текст (`silence_and_unsure_text_are_left_out_doubt_keeps_text`), тишиной судится только часть большего куска (`silence_is_judged_only_inside_a_larger_piece`), понижение частоты без сдвига и потери длины при любых окнах (`live_resampler_keeps_length_and_time`), без наложения частот (`live_resampler_removes_band_above_8khz`), весь звук 48 кГц доходит до Silero, громкий звук принимается (`live_processor_at_48k_keeps_timeline`). На модели: `ru_en_tests` (`docs/dev.md`).

## 17. Правки ядра: надёжность записи

Разрешение владельца 2026-12-10: правки `src-tauri` для задачи «надёжность записи». Форматы данных, миграции и ключи не менялись. Прежние команды и события работают как раньше; добавлены одна команда и семь событий.

| Файл | Что | Зачем |
|---|---|---|
| `src-tauri/src/audio/session_watch.rs` (новый) | Чистая логика сторожа записи и счётчика тишины с тестами: кадры источника пропали на 5 с (`SOURCE_STALL_SECS`) - открыть заново, не больше двух раз подряд (`MAX_RECOVERY_ATTEMPTS`); не вышло - «источник потерян»; ни одного кадра ни с одного источника 15 с (`ALL_STALL_SECS`) - остановка; речи нет 10 минут (`IDLE_ASK_SECS`) - вопрос, ещё 5 минут (`IDLE_STOP_AFTER_ASK_SECS`) - остановка. На паузе и во сне Mac счёт стоит | Ни одного состояния «таймер идёт, звук не пишется»; забытая запись не идёт бесконечно |
| `src-tauri/src/audio/recording_commands.rs` | Один путь старта (`start_session`) вместо двух копий: `recording-starting` уходит сразу, модель грузится параллельно с подготовкой звука, предел старта 30 с (`START_LIMIT`); сторож (`spawn_session_watch`), честная остановка (`request_auto_stop`), повторное открытие микрофона и звука компьютера; `stop_recording` не запускается второй раз, пока идёт первая остановка; журнал времени стадий `[START]` и `[STOP]`; команда `recording_keep_going` | Шаги 2-4 и 6 задачи |
| `src-tauri/src/audio/recording_state.rs` | Счётчики кадров микрофона и звука компьютера и сегментов речи; `report_error` больше не гасит состояние молча (раньше после ошибки флаг записи оставался поднятым, а звук не шёл), решение об остановке принимает сторож | Причина «запись числилась идущей» |
| `src-tauri/src/audio/pipeline.rs` | Отметка каждого кадра источника и каждого сегмента речи, отданного на распознавание | Данные для сторожа |
| `src-tauri/src/audio/incremental_saver.rs` | Счётчик отказов записи куска на диск (`SAVE_FAILURES`); сторож шлёт `recording-save-failing` один раз за запись | Раньше отказ был только в журнале |
| `src-tauri/src/audio/stream.rs`, `recording_manager.rs` | Вынуть и поставить поток звука компьютера (как уже было у микрофона) | Повторное открытие источника |
| `src-tauri/src/audio/start_stop_bench.rs` (новый, только замеры, `#[ignore]`) | Загрузка и выгрузка моделей, кадры звука компьютера в тишине, час записи на тишине | Цифры диагноза в PR |
| `src-tauri/src/audio/mod.rs`, `lib.rs` | Модули и команда в списке | Подключение |
| `.github/workflows/shade-check.yml` | Шаг `cargo test -p shade --lib -- audio::session_watch` | Таблица случаев в CI |

Новые события ядра: `recording-idle-ask`, `recording-idle-cleared`, `recording-source-lost`, `recording-source-back`, `recording-save-failing`, `recording-auto-stopping`, `recording-auto-stopped`. `recording-error` теперь слушает интерфейс (`frontend/src/shade/lib/use-recording-watch.ts`). После автоостановки ядро шлёт `recording-stop-complete`, как после остановки из трея: встречу сохраняет тот же код.

Замеры идут локально: `docs/dev.md`.

## 18. Правки ядра: утечка памяти Metal у Whisper

Разрешение владельца 2026-12-22 («Исправить утечку»): разовая правка ядра только для этой утечки. Команды, события, форматы данных, миграции, ключи и параметры распознавания не менялись. Замеры и решение: `docs/case/decisions.md`, 2026-12-22.

| Файл | Что | Зачем |
|---|---|---|
| `src-tauri/vendor/whisper-rs-sys/` (новый) | Копия `whisper-rs-sys` 0.11.1 с crates.io (SHA-256 архива `76bab42b2c319e3a1e0280137c59368072348d3277873c7588b6466a127dca58`), без `Cargo.toml.orig` | Библиотеку нельзя поправить снаружи |
| `src-tauri/vendor/whisper-rs-sys/whisper.cpp/ggml/src/ggml-metal.m` | Изменённый файл копии (второй: `build.rs`, раздел 19), места помечены `Shade:`. После компиляции шейдеров освобождаются исходник и параметры; подготовка Metal идёт в своём `@autoreleasepool` (временные объекты Metal удаляются сразу) | После каждого состояния Whisper, то есть каждого куска речи, оставалось около 415 КБ до перезапуска |
| `Cargo.toml` (корень) | `[patch.crates-io]` на копию, `exclude` для неё | `[patch]` в `src-tauri/Cargo.toml` cargo не читает |
| `frontend/.gitignore` | Исключение для копии | Правило `whisper.cpp/` прятало её от git |
| `src-tauri/src/whisper_engine/metal_leak_tests.rs` (новый, только тесты), `mod.rs` | Прирост памяти на цикл Metal и на состояние Whisper, в отдельном процессе. На виртуальной видеокарте GitHub память её драйвера не считается, контрольная утечка 384 КБ обязана быть видна | Утечка не вернётся незаметно |
| `.github/workflows/shade-check.yml` | Шаг `cargo test -p shade --lib -- whisper_engine::metal_leak audio::common` | То же в CI (вместе с проверкой из раздела 19) |

При обновлении `whisper-rs`: удалить копию и `[patch]`, прогнать `metal_leak_tests`. Прошли: копия больше не нужна. Упали: перенести правку.

## 19. Правки ядра: модель не остаётся в памяти без записи

Разрешение владельца 2026-12-22 («надо бы зависания все пофиксить баги и тд»). Команды, события, форматы данных, миграции, ключи и параметры распознавания не менялись.

| Файл | Что | Зачем |
|---|---|---|
| `src-tauri/src/audio/common.rs` | `unload_after_failed_start()` и правило `model_is_in_use` | Запись не стартовала, а модель уже загрузилась: раньше она висела до следующей записи |
| `src-tauri/src/audio/recording_commands.rs` | Выгрузка после ошибки старта и после предела ожидания; задача загрузки, которую уже никто не ждёт, выгружает модель сама | Оба пути, на которых старт не дошёл до записи |
| `src-tauri/src/audio/transcription/engine.rs` | `set_live_engine_kind` виден внутри ядра | Нужен тесту |
| `src-tauri/vendor/whisper-rs-sys/whisper.cpp/ggml/src/ggml-metal.m` | Замок вокруг счётчика видеокарты (`ggml_backend_metal_device_acq` и `_rel`) | Две модели грузились или выгружались одновременно: одна не загружалась или процесс падал |
| `src-tauri/vendor/whisper-rs-sys/build.rs` | Следит за `ggml-metal.m` и копирует его заново при каждой сборке библиотеки | Сборщик смотрел только на `wrapper.h`: на уже собранной папке `target` правка тихо не попадала в приложение |
| `src-tauri/src/whisper_engine/metal_leak_tests.rs` (только тесты) | `metal_device_is_shared_safely`: четыре потока берут и отпускают видеокарту | Гонка не вернётся незаметно |
| `src-tauri/src/whisper_engine/lang_guard.rs`, `audio/transcription/worker.rs` | `release()` в конце записи на GigaAM; счёт остаётся | Определитель языка держал модель до закрытия приложения |

| Случай | Ожидаемое |
|---|---|
| Модель загрузилась, звук отказал или предел ожидания вышел | Модель выгружена, ошибка показана сразу |
| Старт отклонён, потому что запись уже идёт (или дописывается хвост) | Модель не трогаем |
| Идёт импорт или «Распознать заново» | Модель не трогаем, задача выгрузит её сама |
| Старт брошен по пределу ожидания, модель догрузилась позже | Её выгружает сама задача загрузки |
| Сразу начали новую запись | Выгрузка ждёт замок движка и видит идущую запись |
| Модель не успела загрузиться | Выгружать нечего |
| Определитель выгружен, пришёл новый кусок | Загрузится снова |
| Две модели Whisper грузятся или выгружаются одновременно | Обе работают |

## 20. Правки ядра: остановка записи

Разрешение владельца 2026-12-23: правки `src-tauri` для задачи «быстро стартовать и останавливаться, не расти в памяти, не терять запись». Команды, события, форматы данных, миграции и ключи не менялись.

| Файл | Что | Зачем |
|---|---|---|
| `src-tauri/src/audio/final_writer.rs` (новый) | Один ffmpeg на всю запись пишет `audio.mp4.part` тем же звуком, что уходит в куски `.checkpoints` | После «Остановить» все куски декодировались и звук кодировался заново: 36 минут записи закрывались 7 с |
| `src-tauri/src/audio/incremental_saver.rs` | На остановке закрывает готовый файл и сверяет длину; не сошлось или кодировщик отказал: прежняя склейка кусков | Куски остаются страховкой и источником восстановления |
| `src-tauri/src/audio/checkpoint_merge.rs` | Кодировщик, параметры и проверка длины доступны соседнему модулю | Один способ кодировать звук |
| `src-tauri/src/audio/recording_commands.rs`, `recording_manager.rs`, `recording_saver.rs` | Звук сохраняется одновременно с распознаванием хвоста; реплики пишет отдельный приёмник (`TranscriptSink`), его слушатель снимается после хвоста | Последние 10 с звука ждали в памяти конца распознавания (до 10 минут). Реплики хвоста приходили, когда их уже некому было записать в `transcripts.json` |
| `src-tauri/src/audio/pipeline.rs` | Остаток звука короче окна в 600 мс отдаётся при остановке | Последние доли секунды не попадали в файл |
| `src-tauri/src/audio/recording_preferences.rs`, `stream.rs`, `lib.rs` | Крючки `cfg(test)`: папка записей и файл вместо микрофона | Настоящие команды в тестах |
| `file_mic.rs`, `recording_bench.rs`, `recording_parts_bench.rs`, `stop_tests.rs`, `tests/fixtures/recording/make.py`, `scripts/bench-recording.sh` (новые, только тесты и замеры) | Запись целиком: файл вместо микрофона, дальше настоящий конвейер | Цифры в `docs/case/metrics.md`, повтор: `docs/dev.md` |
| `.github/workflows/shade-check.yml` | `audio::final_writer`, `stop_tests` и счёт WER в шаге склейки | Таблица случаев в CI |

| Случай | Ожидаемое | Тест |
|---|---|---|
| Обычная остановка | Звук в `audio.mp4` до конца распознавания хвоста, последняя реплика в `transcripts.json` | `stop_saves_audio_before_the_tail_and_keeps_late_text` |
| Две остановки сразу (кнопка и сторож) | Одна встреча, одно событие, обе команды без ошибки | `double_stop_saves_once` |
| Кодировщик упал посреди записи | Файл собирается из кусков, как раньше | `dead_final_encoder_falls_back_to_merging_chunks` |
| Кодировщик завис | Запись звука его не ждёт, предел закрытия 10 с, дальше куски | `stuck_encoder_never_holds_the_recording` |
| Кусок не записался на диск | Готовый файл бросаем, звук остаётся в памяти до удачной записи | `failed_chunk_drops_the_final_file_and_keeps_the_sound` |
| ffmpeg не найден | Ошибка, а не падение | `missing_ffmpeg_is_an_error` |
| Сбой или выключение на записи | `audio.mp4.part` не читается, встреча собирается из кусков | `crash_recovery` (прежние тесты) |

## 21. Правки ядра: индекс реплик по встрече

Разрешение владельца 2026-12-23: правка `src-tauri` ради скорости списка встреч. Команды, события, таблицы и миграции не меняются.

| Файл | Что | Зачем |
|---|---|---|
| `src-tauri/src/database/indexes.rs` (новый) | `CREATE INDEX IF NOT EXISTS idx_transcripts_meeting_id` | Запрос реплик одной встречи читал реплики всех встреч |
| `src-tauri/src/database/manager.rs`, `mod.rs` | Вызов сразу после миграций | Индекс появляется и у старых баз |
| `.github/workflows/shade-check.yml` | Шаг `database::indexes` | Таблица случаев в CI |

| Случай | Ожидаемое | Тест |
|---|---|---|
| Число реплик, страница реплик, удаление одной встречи | Поиск по индексу, чужие встречи не читаются | `one_meeting_is_read_without_scanning_the_others` |
| База прежней версии с репликами, у части нет времени | Реплики на месте, порядок прежний | `existing_database_keeps_lines_and_their_order` |
| Повторный запуск | Ничего не меняется | `opening_again_changes_nothing` |
| Возврат на прежнюю версию приложения | База открывается | `older_version_still_opens_the_database` |
| Индекс не построился | Приложение запускается и работает как раньше, запись в журнале | `failed_index_does_not_block_the_app` |

## 22. Правки ядра: дата встречи - её начало

Разрешение владельца 2026-12-24. Команды, поля ответов, таблицы и миграции не меняются; записанные строки и файлы тоже.

| Файл | Что | Зачем |
|---|---|---|
| `src-tauri/src/crash_recovery/start.rs` (новый) | `started_at`: начало встречи из `metadata.json`, иначе из имени папки | Строка в базе появляется после «Остановить», датой было время сохранения |
| `src-tauri/src/database/repositories/transcript.rs` | `created_at` новой встречи - начало, `updated_at` - сохранение | Новые встречи датированы верно в самой базе |
| `src-tauri/src/api/api.rs` | `api_get_meeting_metadata` отдаёт начало | Верно и у встреч, сохранённых раньше, без переписывания базы |
| `.github/workflows/shade-check.yml` | `database::repositories::transcript` в шаге индекса | Таблица случаев в CI |

| Случай | Ожидаемое | Тест |
|---|---|---|
| Встреча на час | Начало из `metadata.json` | `hour_long_meeting_shows_when_it_started`, `saved_meeting_is_dated_by_its_start` |
| `metadata.json` нет или он битый | Минута из имени папки | `unreadable_metadata_falls_back_to_the_folder_name` |
| Нет и папки | Время сохранения, как раньше | `without_any_trace_the_saved_time_stays` |
| Импорт файла | Когда добавили, как раньше | `imported_file_keeps_the_time_it_was_added` |
| «Распознать заново» создало `metadata.json` само | Имя папки, а не время распознавания | `retranscription_metadata_is_not_the_start` |
| Часы перевели назад во время записи | Время сохранения | `start_after_saving_is_ignored` |

## 23. Правки ядра: ранние версии и копия базы

Разрешение владельца 2026-12-27. Команды, события, форматы данных, миграции и ключи не меняются. У людей вне канала поведение прежнее.

| Файл | Что | Зачем |
|---|---|---|
| `src-tauri/src/early.rs` (новый) | Адрес ранних версий для тех, у кого есть отметка `early-channel`; копия базы при смене версии | Владелец проверяет новое на своих встречах до общего выпуска |
| `src-tauri/src/lib.rs` | Адрес решается до запуска плагина обновлений | Плагин читает адреса один раз при запуске |
| `src-tauri/src/database/setup.rs` | Копия до первого открытия базы | После открытия миграции уже применены |
| `.github/workflows/shade-check.yml` | Шаг `early::` | Таблица случаев в CI |

| Случай | Ожидаемое | Тест |
|---|---|---|
| Обычный человек, отметки нет | Адрес прежний, копий нет | `ordinary_person_stays_on_the_ordinary_address`, `smoke-upgrade.sh` без `early` |
| Общий конфиг репозитория | Раннего адреса в нём нет | `repository_config_is_the_ordinary_channel` |
| Общий выпуск у человека с отметкой | Ранний адрес первым, обычный запасным | `marked_person_gets_early_versions_from_an_ordinary_release` |
| Первый запуск новой версии | Копия до открытия базы, в отметке версия | `new_version_copies_the_database_before_opening_it`, `smoke-upgrade.sh early` |
| Прежняя версия упала, правки в журнале `-wal` | Журнал тоже в копии | `copy_keeps_what_a_crash_left_in_the_journal` |
| Повторный запуск той же версии | Второй копии нет | `same_version_does_not_copy_again` |
| Базы ещё нет | Только отметка | `first_launch_only_leaves_the_mark` |
| Копия не вышла (нет места, нет прав) | Запуск идёт дальше без копии, ошибка в журнале, при следующем запуске вторая попытка | `failed_copy_does_not_stop_the_launch_and_is_tried_again` |
| Копий больше трёх, осталась недописанная | Остаются три последние, недописанная уходит | `keeps_three_latest_and_drops_an_unfinished_one` |
| Часы перевели назад | Новая копия не удаляется | `fresh_copy_survives_a_clock_set_back` |

## 24. Правки ядра: лишняя тишина в записи

Разрешение владельца 2026-12-28. Команды, события, форматы данных, миграции и ключи не меняются.

`src-tauri/src/audio/pipeline.rs`, `AudioMixerRingBuffer::can_mix`: окно смешивания (600 мс, с 2026-12-30 200 мс, раздел 26) берётся, когда его набрали оба источника. Раньше хватало одного, второму вместо последней порции дописывалась тишина. Запись растягивалась (на раннере 1800 с стали 1838,5; на Mac владельца 23.12 час стал длиннее на 22,6 с), а внутри слов появлялись разрывы. Отставший источник ждём до 300 мс, на столько же позже окно уходит на распознавание, если звука компьютера нет совсем.

| Случай | Ожидаемое | Тест |
|---|---|---|
| Источники приходят вразнобой | Длина та же, разрывов нет ни в одном | `sources_out_of_step_get_no_silence_inside` |
| Только микрофон | Целый, окна уходят, вечного ожидания нет | `microphone_alone_is_whole_and_not_held_back` |
| Звук компьютера пропал посреди записи | Микрофон целый | `microphone_is_whole_when_the_other_source_stops` |
| Звук компьютера включился позже | Микрофон целый, лишней длины нет | `late_source_does_not_tear_the_microphone` |
| 30 минут настоящего конвейера | Сохранено столько же, сколько записано (1 с) | `long-recording.yml` |

## 25. Правки ядра: определитель слушает куски без текста, одна строка о длинном куске

Разрешение владельца 2026-12-30. Команды, события, форматы данных, миграции и ключи не меняются.

- `src-tauri/src/audio/transcription/worker.rs`: определитель языка (`lang_guard::observe`) слушает и куски, на которых GigaAM не дала текста. На чужом языке она часто молчит, и как раз эти куски раньше не считались английскими. Кусок, где модель сбоила, не слушаем: сбой ничего не говорит о языке.
- `src-tauri/src/audio/vad.rs`: предупреждение о длинном куске (больше 62 с речи подряд) пишется один раз на кусок. Раньше строка шла на каждые 30 мс, и журнал забивался.

Почему кусок растёт больше 62 с при живой нарезке 6-8 с: он растёт не на живой записи. Живую нарезку задаёт `LiveLimits`, а импорт и «Распознать заново» идут без неё и режут только по паузе в 2 с. Лекция без таких пауз даёт один длинный кусок, его потом делит сама модель. Поэтому там это обычная строка журнала, а на живой записи предупреждение: значит, нарезка сломалась.

| Случай | Ожидаемое | Тест |
|---|---|---|
| Кусок с текстом | Определитель слушает | `guard_listens_to_pieces_without_text_but_not_to_failures` |
| GigaAM не дала текста | Определитель слушает | тот же |
| Модель сбоила | Определитель не слушает | тот же |
| Живая запись, 150 с речи без пауз | Куски не длиннее 8 с, длинных кусков 0 | `long_piece_is_logged_once_and_never_happens_live` |
| Импорт, 150 с речи без пауз | Один кусок целиком, одна строка в журнале | тот же |

## 26. Правки ядра: черновик живого текста (TinyASR)

Разрешение владельца 2026-12-30. Прежние команды, события, форматы данных, миграции и ключи не меняются. Новое: событие `transcript-draft`, команды `tinyasr_*`, события загрузки `tinyasr-model-download-*`, папка `models/tinyasr`.

Как устроено: TinyASR (32 МБ, чистый Rust, `src-tauri/vendor/tinyasr`) слушает тот же звук, что детектор речи, и отдаёт слова сразу. Основная модель распознаёт кусок как раньше, её текст встаёт на место черновика.

- `src-tauri/src/audio/draft.rs`: свой поток `shade-draft`, правила показа, выключение.
- `src-tauri/src/audio/vad.rs`: `with_tap`, `take_16k`, `open_piece_start_ms`: копия звука 16 кГц и начало открытого куска.
- `src-tauri/src/audio/pipeline.rs`: звук и куски идут черновику; окно смешивания 200 мс вместо 600 (столько звук ждал ещё до распознавания).
- `src-tauri/src/audio/transcription/worker.rs`: кусок закончен, с текстом или без, его слова из черновика уходят.
- `src-tauri/src/tinyasr_engine/`: каталог модели, загрузка, распаковка.
- `src-tauri/src/parakeet_engine/parakeet_engine.rs`: у модели может быть запасной адрес (`mirror_base_url`). У Parakeet и GigaAM его нет, они качаются как раньше.
- `Cargo.toml`: `rust-version` 1.85 (TinyASR написана на edition 2024); в сборке для разработки TinyASR с оптимизацией, иначе она занимает целое ядро.

Слово черновика видно, только пока его кусок речи ждёт основную модель. Отсюда следуют почти все строки таблицы.

| Случай | Ожидаемое | Тест |
|---|---|---|
| Черновик и данные | Не попадает в базу, папку записи, итоги, название, поиск, счётчики и восстановление: `transcript-update` он не шлёт | `draft_event_is_not_a_transcript`, `live-draft.test.ts` |
| Точный текст пришёл | Уходят только слова его куска, порядок прежний | `exact_text_replaces_its_own_words_only`, `live-draft.test.ts` |
| Основная модель отстала на кусок | Оба куска видны, уходят по очереди | `queued_pieces_leave_one_by_one` |
| «Остановить» посреди фразы | Хвост виден, пока его не закончит основная модель | `stop_keeps_the_tail_until_the_exact_text` |
| Пауза, сон Mac, смена микрофона | Время слов считается по звуку, а не по часам: черновик и куски не расходятся | `pause_and_gap_do_not_shift_the_draft` |
| Тишина, шум, музыка | Детектор речи молчит, слов нет | `words_outside_speech_are_not_shown`, `check_on_real_model` (вручную) |
| Ослышка похожа на ругательство | Слово придерживается, сказанное на самом деле придёт с точным текстом | `obscene_guess_is_held_back` |
| Файлов модели нет или они повреждены | Черновика нет, запись как раньше | `model_that_did_not_load_leaves_the_recording_alone`, `broken_files_are_an_error_not_a_crash` |
| TinyASR упала | Черновик убран до конца записи, запись идёт | `crash_of_the_model_clears_the_draft_only` |
| Mac не успевает: черновик отстал на 2 с или у основной модели 3 куска в очереди, и так дольше 6 с | Черновик выключается до конца записи | `slow_mac_turns_the_draft_off`, `main_model_falling_behind_turns_the_draft_off` |
| macOS сообщает о сильном нагреве | То же | `hot_mac_turns_the_draft_off` |
| Модель грузится дольше минуты | Звук не копится, черновик выключается | `waiting_audio_is_bounded_while_the_model_loads` |
| Запись на несколько часов | Память черновика не растёт | `memory_does_not_grow_with_the_meeting`, час вручную |
| Язык встреч не русский и не английский | Черновика нет, модель не качается | `language_of_the_draft`, `speech-variant.test.ts` |
| Hugging Face или GitHub ответил 429, 5xx, обрыв | Второй адрес, докачка с того же места | `mirror_takes_over_after_429_and_resumes` |
| Оба адреса отказали | Скачанная часть цела, попытка при следующем запуске | `both_sources_refused_keeps_the_partial_file` |
| Нет места на диске | Ошибка сразу, второй адрес не пробуем | `disk_error_does_not_try_the_mirror` |
| Прежняя версия Shade | Папку `models/tinyasr` и события не знает, работает как раньше | настройки не меняются |

## 27. Правки ядра: английские фразы на русской модели

Разрешение владельца 2026-12-30. Команды, события, форматы данных, миграции и ключи не меняются. В счёте `lang_guard_take` новое поле `written_seconds`.

Как устроено: GigaAM понимает только русский. Определитель языка (Whisper tiny, раздел 25) и так слушает каждый её кусок. Где он уверен в английском, кусок или его часть переписывает TinyASR с языком `en`. Русские куски идут в GigaAM ровно как раньше.

- `src-tauri/src/tinyasr_engine/english.rs`: деление по языкам, проверка ответа, сборка текста.
- `src-tauri/src/tinyasr_engine/mod.rs`: одна копия модели на черновик и на английские куски, «Частые слова» передаются в `set_context_phrases`.
- `src-tauri/src/whisper_engine/lang_guard.rs`: ответ про кусок (`judge`) отделён от счёта (`count`), сколько английского уже записано (`count_written`).
- `src-tauri/src/audio/transcription/worker.rs`, `import.rs`, `retranscription.rs`: один и тот же путь для записи, импорта и «Распознать заново».
- `src-tauri/src/audio/transcript_quality.rs`: английская фраза, записанная TinyASR, не выбрасывается как «чужой язык».
- `src-tauri/src/audio/draft.rs`: язык черновика следует за точным текстом: собеседник перешёл на английский, черновик переходит тоже.

| Случай | Ожидаемое | Тест |
|---|---|---|
| Русский кусок | Один вопрос определителю, весь кусок у GigaAM | `russian_piece_is_not_split` |
| Русская и английская фраза в одном куске | Делится по паузе, каждая часть у своей модели | `languages_are_split_at_pauses` |
| Определитель не уверен | Часть идёт с соседней; неясно всё - решает кусок целиком | `unclear_part_follows_its_neighbour` |
| Определитель ошибся на русской речи | TinyASR не слышит связного английского (меньше слова в секунду), текст GigaAM цел | `false_english_leaves_the_piece_to_gigaam` |
| Пара слов, похожих на английские, внутри русской фразы | Фраза не рвётся | `short_english_part_is_not_trusted` |
| Кусок импорта до 25 с, внутри английская фраза | Проверяется по частям | `long_piece_is_checked_by_parts` |
| TinyASR не скачана, повреждена или упала | Текст GigaAM и карточка «Услышан английский», как раньше | `false_english_leaves_the_piece_to_gigaam`, `english-heard.test.ts` |
| Определителя нет | Всё пишет GigaAM | `verdict` пуст, путь прежний |
| Английский уже записан | Встреча не распознаётся заново на Whisper | `english-heard.test.ts` |
| Черновик при смене языка | Сказанные слова не пропадают, время не сдвигается | `switching_the_language_keeps_the_words_said_before`, `a_new_pass_counts_time_from_the_start_of_the_recording` |
| Прежняя версия Shade | Полей и модели не знает, работает как раньше | настройки не меняются |

## 28. Правки ядра: «Лёгкая», TinyASR основной моделью

Разрешение владельца 2026-12-30. Команды, события, форматы данных, миграции и ключи не меняются. В событии `transcription-engine-fallback` поля прежние, в `from` и `to` теперь бывает `tinyasr`.

Как хранится: в `transcript_settings` лежит `provider = gigaam`, `model = tinyasr-en-ru-uk`. Прежняя версия Shade имя модели у GigaAM не читает и работает на GigaAM. На незнакомый `provider` она ответила бы отказом записи.

- `src-tauri/src/tinyasr_engine/light.rs`: какие языки понимает, загрузка на запись и выгрузка после неё.
- `src-tauri/src/tinyasr_engine/english.rs`: русские куски пишет GigaAM или TinyASR (`Main`), английские всегда TinyASR с языком `en`.
- `src-tauri/src/audio/transcription/engine.rs`: `EngineKind::Tinyasr`, порядок замены `fallback_order`, запись на TinyASR, пока качается Whisper.
- `src-tauri/src/audio/transcription/worker.rs`, `import.rs`, `retranscription.rs`, `common.rs`, `recording_commands.rs`, `draft.rs`: новая модель в записи, импорте и «Распознать заново».
- `src-tauri/src/gigaam_engine/commands.rs`, `whisper_engine/commands.rs`: «есть ли чем распознавать» учитывает TinyASR, иначе интерфейс не дал бы начать запись.

| Случай | Ожидаемое | Тест |
|---|---|---|
| Откат на прежнюю версию Shade с выбранной «Лёгкой» | Запись идёт на GigaAM или её замене | `light_model_is_stored_as_gigaam` |
| Язык встреч не русский и не английский | «Лёгкая» не предлагается и не заменяет другую модель | `only_russian_and_english_meetings`, `speech-choice.test.ts` («предлагается только для…») |
| Выбрана «Лёгкая», язык сменили на немецкий | Модель по языку, карточка с причиной и «Вернуть» | `speech-choice.test.ts` («язык встреч стал немецким») |
| GigaAM ещё качается или повреждена | Whisper, если есть пригодная, потом TinyASR, Parakeet, Whisper Tiny | `gigaam_is_replaced_by_the_most_accurate_ready_model` |
| Whisper Turbo ещё качается | Пишет TinyASR. Другая пригодная Whisper скачана: она, как раньше | `tinyasr_works_while_whisper_downloads` |
| Whisper Tiny выбрал человек | Пишет Whisper Tiny | тот же |
| Файлы «Лёгкой» удалены или повреждены | GigaAM (русский), Whisper, Parakeet; карточка называет причину | `light_model_is_replaced_too` |
| Не скачано ничего | Запись не начинается, причина выбранной модели | `validate_with_fallback`, как раньше |
| «Распознать заново» и импорт | На выбранной «Лёгкой», язык из окна; другой язык идёт на Whisper | `rerecognize.test.ts` |
| Английская встреча на «Лёгкой» | Пишет сама, «Услышан английский» и повторного распознавания нет | `speech-choice.test.ts` («английскую встречу…») |
| Статистика | `tinyasr` в закрытом списке, имя файла не уходит | `stats.test.ts` |
| Parakeet или Whisper Tiny выбраны либо скачаны | Остаются в списке и работают | `speech-choice.test.ts` («у кого они выбраны…») |
| «Удалить» TinyASR | Нельзя, пока она пишет черновик | `speech-choice.test.ts` («не удаляется…») |

## 29. Правки ядра: созвон (сигналы)

Правки `src-tauri` в этой задаче разрешил владелец 30.12.2026. Форматы данных, миграции и прежние ключи не меняются.

| Файл | Что |
|---|---|
| `src-tauri/src/call_detect/signals.rs` | новый: чтение трёх сигналов по программам |
| `src-tauri/src/call_detect/apps.rs` | новый: про какие программы спрашиваем, остальное молчит |
| `src-tauri/src/call_detect/engine.rs` | новый: чистая логика показа, без окон и часов |
| `src-tauri/src/call_detect/{panel,place}.rs` | новые: окно плашки (своя `NSPanel`, содержимое окна Tauri переезжает в неё) и её место |
| `src-tauri/src/call_detect/runtime.rs` | новый: поток наблюдения, команды `calls_*` и `call_*`, события `call-*` |
| `src-tauri/src/call_detect/{prefs,login_item}.rs` | новые: `calls.json` в папке данных (новый файл, прежние не тронуты), «Открывать при входе» через `SMAppService` |
| `src-tauri/src/tray.rs` | точка у значка и пункт «Записать созвон» (`set_call_offer`) |
| `src-tauri/src/audio/recording_commands.rs` | `is_recording_now()`: тот же флаг без ожидания |
| `src-tauri/tauri.conf.json` | разрешения окна `call`: только события |
| `src-tauri/tools/call-probe/` | новая программа замера, в сборку Shade не входит |

| Случай | Ожидаемое | Тест или замер |
|---|---|---|
| macOS старше 14 | `Unsupported`, дальше не читаем | `signals::supported` |
| Core Audio или список «не засыпать» не ответили | `Failed`, прежний снимок не додумываем | тип `ReadError` |
| Процесс завершился между списком и вопросом | Пропускаем, это не сбой | `SignalReader::read` |
| Помощник Chrome | Сводится к Chrome | `helper_path_leads_to_the_outer_app`, замер |
| Незнакомая пометка | Не выходит из чтения | `marks_are_known_texts_only` |
| Свой процесс и свой WebKit | Не видны | `main_bundle_id` |

Когда предлагать запись (`engine.rs`, тесты там же, `cargo test -p shade --lib -- call_detect`):

| Случай | Ожидаемое | Тест |
|---|---|---|
| Программа для звонков: микрофон и звук 5 с | Плашка | `call_app_shows_after_five_seconds` |
| Проверка звука или камеры короче 5 с | Молчим | `mic_check_shorter_than_five_seconds_is_silent` |
| Голосовое в Telegram: микрофон без звука | Молчим | `voice_message_has_no_sound_and_is_silent` |
| Голосовой ввод в Chromium: пометки нет | Молчим | `voice_input_in_chromium_has_no_mark_and_is_silent` |
| Зал ожидания, вход с выключенным микрофоном | Молчим, пока микрофон не включат | `waiting_room_without_mic_is_silent_until_mic_is_on` |
| Вкладка WebRTC висит без микрофона | Молчим, следующий звонок она не прячет | `idle_webrtc_tab_*` |
| Safari, Firefox | 8 с | `safari_waits_eight_seconds` |
| Незнакомая программа, OBS, диктовка | Молчим всегда | `unknown_app_is_never_offered`, `unknown_dictation_and_recorders_are_never_offered` |
| Звонок шёл до запуска Shade | Одна плашка | `call_already_running_at_launch_is_offered_once` |
| Смена наушников, обрыв связи до 60 с | Тот же звонок | `headphones_swap_is_the_same_call`, `mic_free_for_59_seconds_*` |
| Страница отпустила микрофон, собеседников слышно | Тот же звонок сколько угодно | `long_mute_in_chromium_is_the_same_call` |
| Два звонка сразу | По очереди, плашка одна | `two_calls_are_offered_one_after_another` |
| 12 с без ответа; под указателем | Уходит; отсчёт стоит | `leaves_after_twelve_seconds_*`, `hover_stops_the_countdown` |
| Звонок кончился раньше ответа | Уходит, отказом не считается | `call_that_ends_first_*` |
| Два отказа или молчания подряд | Только точка и пункт меню | `after_two_misses_only_the_menu_offers` |
| Запись в этой программе | Счёт с нуля | `recording_from_the_menu_resets_the_count`, `misses_must_be_in_a_row` |
| Запись идёт или начата из окна | Молчим, плашка уходит | `silent_while_recording_*`, `recording_from_the_window_*` |
| Модель не скачана, нет доступа к микрофону | Про этот звонок больше не спрашиваем | `failed_start_does_not_ask_again_about_this_call` |
| Ответ о старте потерялся | Через 45 с снова замечаем звонки | `lost_start_answer_does_not_silence_forever` |
| «Не спрашивать для …», общий выключатель | Ни плашки, ни точки; возврат с чистым счётом | `muted_app_*`, `returned_app_*`, `main_switch_*` |
| Сбой чтения | Молчим; это не звонок и не конец звонка | `broken_reading_*` |
| Сон Mac | Время стоит, звонок тот же | `sleep_is_the_same_call` |

Конец созвона (`engine.rs`, `watch_end`):

| Случай | Ожидаемое | Тест |
|---|---|---|
| Ни микрофона, ни пометки 20 с | Вопрос, через 10 с остановка с сохранением | `finished_call_asks_after_twenty_seconds_*`, живой прогон |
| Микрофон выключен, все молчат хоть час | Не конец, пока стоит пометка | `muted_mic_is_not_the_end_while_the_mark_is_there` |
| Обрыв связи до 20 с | Не конец | `reconnect_within_twenty_seconds_*` |
| Созвон вернулся во время вопроса | Вопрос снят, запись идёт | `call_that_returns_during_the_countdown_*` |
| «Продолжить» | До конца записи не спрашиваем | `keep_recording_is_asked_once` |
| Запись начата из окна | Не трогаем | `recording_started_from_the_window_is_never_stopped` |
| Программа без замеренного конца (Zoom, Telegram, Safari) | Не трогаем | `apps_without_a_measured_end_are_never_stopped` |
| Сбой чтения | Не конец, 20 с заново | `broken_reading_is_not_the_end_*` |
| Вопрос не удалось показать | Не останавливаем | `runtime.rs`, `step` |
| Mac уснул во время вопроса | Отсчёт стоит до пробуждения | живой прогон, крышка закрыта на 31 с |

Плашка (`panel.rs`, `runtime.rs`; проверено в отдельной сборке на macOS 27, 31.12.2026):

| Случай | Ожидаемое | Тест или проверка |
|---|---|---|
| Плашку открывают и закрывают много раз подряд | Программа не падает | 25 показов подряд, в том числе по 60 мс |
| Окно Shade скрыто, нажали «Записать» | Запись идёт через секунду, окно не открылось | прогон со звонком в Chrome |
| Страница плашки не открылась за отведённое время | Плашки нет, отказом не считаем | `pill_nobody_saw_is_not_a_miss` |
| Модель не скачана, нет микрофона, отказ ядра | «Запись не началась», причина, «Открыть Shade» | `calls.test.ts`, прогон с подставленным отказом |
| Звонок кончился при открытом меню | Закрываются и меню, и плашка | прогон |
| Показ экрана | В захвате плашки нет | поток ScreenCaptureKit и `screencapture` |
| `calls.json` повреждён или не записался | Функция выключена, файл цел; запись не задета | тесты `prefs.rs` |
| Монитор слева или сверху, вырез | Под строкой меню того же монитора | тесты `place.rs` |
