// Русские тексты для оригинальных компонентов, которые Shade показывает как есть:
// секции настроек, мастер первого запуска, диалоги импорта и повторного
// распознавания, тосты. Оригинальные файлы не меняются: строки подменяются
// при показе (см. LegacyBridge и toasts.ts). Ключ: текст оригинала без
// лишних пробелов. Если строки нет в словаре, она остаётся как есть, а в dev
// попадает в консоль, чтобы её можно было добавить.

import { getLang } from './lang';

const EXACT: Record<string, string> = {
  // ---------- общие ----------
  'Loading...': 'Загрузка…',
  // Единицы загрузки: JSX оригинала выводит число и единицу отдельными узлами текста
  MB: 'МБ',
  MiB: 'МБ',
  GB: 'ГБ',
  '/s': '/с',
  'Loading Preferences...': 'Загрузка…',
  'Loading models...': 'Загружаем список моделей…',
  Cancel: 'Отмена',
  Close: 'Закрыть',
  Save: 'Сохранить',
  Retry: 'Повторить',
  'Try Again': 'Повторить',
  Download: 'Скачать',
  Delete: 'Удалить',
  'Re-download': 'Скачать заново',
  'Downloading...': 'Скачиваем…',
  'Cancelling…': 'Отменяем…',
  'Cancel download': 'Отменить загрузку',
  'Cancellation requested': 'Отмена запрошена',
  Recommended: 'Рекомендуем',
  Ready: 'Готово',
  Available: 'Скачана',
  Selected: 'Выбрана',
  Corrupted: 'Повреждена',
  Error: 'Ошибка',
  Failed: 'Ошибка',
  Cancelled: 'Отменено',
  'Waiting...': 'Ожидание…',
  Active: 'Используется',
  Disabled: 'Недоступно',
  Copy: 'Копировать',
  'Copied!': 'Скопировано',
  'Unknown error': 'Неизвестная ошибка',
  'An error occurred': 'Что-то пошло не так',
  'Open Folder': 'Открыть папку',
  'Note:': 'Важно:',
  'Tip:': 'Совет:',
  'Updating...': 'Сохраняем…',
  'Select provider': 'Выберите провайдера',
  'Select model': 'Выберите модель',
  'API Key': 'API-ключ',
  'Enter your API key': 'Вставьте API-ключ',
  'Unlock to edit': 'Разблокировать для правки',
  'Lock to prevent editing': 'Заблокировать от правки',
  Language: 'Язык',
  'Select language': 'Выберите язык',
  Model: 'Модель',
  'Advanced Options': 'Дополнительно',
  BETA: 'БЕТА',
  Step: 'Шаг',

  // ---------- настройки: запись ----------
  'Recording Settings': 'Запись звука',
  'Configure how your audio recordings are saved during meetings.': 'Где и как сохраняется звук встреч',
  'Save Audio Recordings': 'Сохранять звук',
  'Automatically save audio files when recording stops': 'Файл записи сохраняется после остановки',
  'Save Location': 'Папка для записей',
  'File Format:': 'Формат файла:',
  'Recordings are saved with timestamp: recording_YYYYMMDD_HHMMSS.': 'Имя файла содержит дату и время: recording_ГГГГММДД_ЧЧММСС',
  'Audio recording is disabled. Enable "Save Audio Recordings" to automatically save your meeting audio.':
    'Звук не сохраняется. Включите «Сохранять звук», чтобы запись встречи оставалась на диске',
  'Recording Start Notification': 'Напоминание при начале записи',
  'Show reminder to inform participants when recording starts': 'Напомнить предупредить участников, что идёт запись',
  'Default Audio Devices': 'Устройства по умолчанию',
  'Set your preferred microphone and system audio devices for recording. These will be automatically selected when starting new recordings.':
    'Микрофон и источник системного звука, которые выбираются при каждой новой записи',
  'Device selection is locked while a recording is in progress. Connecting a new device mid-recording will not switch to it. Stop the current meeting to change devices.':
    'Во время записи устройства менять нельзя. Остановите запись, чтобы выбрать другие',
  'Preference saved': 'Сохранено',
  'Failed to save preference': 'Не удалось сохранить настройку',
  'Device preferences saved': 'Устройства сохранены',
  'Failed to save device preferences': 'Не удалось сохранить устройства',
  'Audio Devices': 'Устройства',
  Microphone: 'Микрофон',
  'Select Microphone': 'Выберите микрофон',
  'Default Microphone': 'Микрофон по умолчанию',
  'No microphone devices found': 'Микрофон не найден',
  'Microphone Levels:': 'Уровень микрофона:',
  'System Audio': 'Системный звук',
  'Select System Audio': 'Выберите источник системного звука',
  'Default System Audio': 'Системный звук по умолчанию',
  'No system audio devices found': 'Источник системного звука не найден',
  'Microphone:': 'Микрофон:',
  'Records your voice and ambient sound': 'ваш голос и звук в комнате',
  'System Audio:': 'Системный звук:',
  'Records computer audio (music, calls, etc.)': 'звук компьютера: созвоны, видео, музыка',
  'Mic Levels:': 'Уровень:',
  'Green = good, Yellow = loud, Red = too loud': 'зелёный: хорошо, жёлтый: громко, красный: слишком громко',
  'Click "Test Mic" to check if your microphone is working': 'Нажмите «Проверить микрофон», чтобы убедиться, что он работает',
  'System Audio Backend': 'Способ захвата системного звука',
  'Audio Capture Methods:': 'Способы захвата:',
  'Try different backends to find which works best for your system.': 'Если системный звук не пишется, попробуйте другой способ',
  '• Backend selection only affects system audio capture': '• Влияет только на системный звук',
  '• Microphone always uses the default method': '• Микрофон всегда пишется стандартным способом',
  '• Changes apply to new recording sessions': '• Изменения действуют со следующей записи',

  // ---------- настройки: распознавание ----------
  'Transcript Model': 'Модель распознавания',
  '⚡ Parakeet (Recommended - Real-time / Accurate)': 'Parakeet: быстро и точно, рекомендуем',
  '🏠 Local Whisper (High Accuracy)': 'Whisper: высокая точность',
  Lightning: 'Быстрая',
  Compact: 'Компактная',
  'Real time • Best for speed, great accuracy': 'В реальном времени • самая быстрая, хорошая точность',
  'Real time • Smaller size': 'В реальном времени • меньше размер',
  'Model downloaded and ready to use': 'Модель скачана и готова',
  'Delete model to free up space': 'Удалить модель и освободить место',
  'Delete model': 'Удалить модель',
  'This may take a few minutes': 'Это займёт несколько минут',
  'Download failed': 'Загрузка не удалась',
  'Delete failed': 'Не удалось удалить',
  'Model removed to free up space': 'Модель удалена',
  'Failed to load models': 'Не удалось загрузить список моделей',
  'Failed to load transcription models': 'Не удалось загрузить список моделей распознавания',
  'Failed to cancel download': 'Не удалось отменить загрузку',
  'Failed to listen for Parakeet model updates': 'Не удалось следить за загрузкой модели',
  'The download is still shutting down. Retry will be available when cleanup completes.':
    'Загрузка ещё останавливается. Повторить можно будет через несколько секунд',
  'File is corrupted. Retry download or delete.': 'Файл модели повреждён. Скачайте заново или удалите',
  'Advanced Models': 'Другие модели',
  'Transcription Language': 'Язык распознавания',
  'ℹ️ Parakeet Language Support': 'Язык в Parakeet',
  'Parakeet currently only supports automatic language detection. Manual language selection is not available. Use Whisper if you need to specify a particular language.':
    'Parakeet определяет язык сам. Чтобы задать язык вручную, выберите Whisper',
  'Current:': 'Сейчас:',
  '⚠️ Auto Detect may produce incorrect results': 'Автоопределение иногда ошибается',
  'For best accuracy, select your specific language (e.g., English, Spanish, etc.)': 'Для точности выберите язык встречи',
  '🌐 Translation Mode Active': 'Включён перевод',
  'All audio will be automatically translated to English. Best for multilingual meetings where you need English output.':
    'Вся речь будет переведена на английский',
  'Transcription will be optimized for': 'Распознавание настроено на',
  'Language preference saved': 'Язык сохранён',
  'Failed to save language preference': 'Не удалось сохранить язык',

  // ---------- настройки: итоги ----------
  'Auto Summary': 'Итоги автоматически',
  'Auto Generating summary after meeting completion(Stopping)': 'Делать итоги сразу после остановки записи',
  'Summary Model Configuration': 'Модель для итогов',
  'Configure the AI model used for generating meeting summaries.': 'Какая модель читает транскрипт и собирает итоги',
  'Failed to load model settings': 'Не удалось загрузить настройки модели',
  'Model settings saved successfully': 'Модель сохранена',
  'Failed to save model settings': 'Не удалось сохранить модель',
  'Model Settings': 'Подключение',
  'Summarization Model': 'Где работает модель',
  'Built-in AI (Offline, No API needed)': 'Встроенная модель: без интернета и ключей',
  'Custom Server (OpenAI)': 'Свой сервер, совместимый с OpenAI',
  'Search models...': 'Найти модель…',
  'No models found.': 'Модели не найдены',
  'No models found. Download a model to get started with Built-in AI.': 'Моделей пока нет. Скачайте одну, чтобы делать итоги без интернета',
  'Built-in AI Models': 'Встроенные модели',
  'Endpoint URL *': 'Адрес сервера *',
  'Base URL of the OpenAI-compatible API': 'Базовый адрес API, совместимого с OpenAI',
  'Model Name *': 'Название модели *',
  'Model identifier to use for requests': 'Идентификатор модели для запросов',
  'API Key (optional)': 'API-ключ, если нужен',
  'Leave empty if not required': 'Оставьте пустым, если не нужен',
  'Max Tokens': 'Максимум токенов',
  'Temperature (0.0-2.0)': 'Температура (0,0–2,0)',
  'Top P (0.0-1.0)': 'Top P (0,0–1,0)',
  'Testing Connection...': 'Проверяем подключение…',
  'Test Connection': 'Проверить подключение',
  'Custom Endpoint (optional)': 'Свой адрес, если нужен',
  'Leave empty or enter a custom endpoint (e.g., http://x.yy.zz:11434)': 'Оставьте пустым или укажите адрес, например http://x.yy.zz:11434',
  'Fetching...': 'Загружаем…',
  'Fetch Models': 'Загрузить модели',
  'Available Ollama Models': 'Модели Ollama',
  'Using:': 'Используется:',
  'Download Ollama': 'Скачать Ollama',
  'Ollama is not installed': 'Ollama не установлена',
  'Please download and install Ollama before downloading models.': 'Установите Ollama, затем скачайте модель',
  'Ollama is not installed or not running. Please download and install Ollama to use local models.':
    'Ollama не установлена или не запущена. Установите и запустите её, чтобы использовать локальные модели',
  'Please enter endpoint URL and model name first': 'Сначала укажите адрес сервера и название модели',
  'Failed to download model': 'Не удалось скачать модель',
  'Failed to delete model': 'Не удалось удалить модель',
  'Failed to load Ollama models': 'Не удалось загрузить модели Ollama',
  'Failed to load OpenRouter models': 'Не удалось загрузить модели OpenRouter',
  'Failed to load Built-in AI models': 'Не удалось загрузить встроенные модели',
  'Failed to save custom OpenAI configuration': 'Не удалось сохранить настройки сервера',
  // описания встроенных моделей приходят из ядра (summary_engine/models.rs)
  'Fastest model. Runs on any hardware with ~1GB RAM. Good for quick summaries.': 'Самая быстрая. Нужен ~1 ГБ памяти. Подходит для коротких итогов',
  'Balanced model. Great quality/speed trade-off. Requires ~3.5GB RAM.': 'Баланс качества и скорости. Нужно ~3,5 ГБ памяти',
  'Balanced Qwen 3.5 model for built-in summaries. Higher quality with modest local requirements.': 'Качество выше при умеренных требованиях',
  'High-quality Qwen 3.5 model for built-in summaries. Best local Qwen option in the current lineup.': 'Лучшее качество среди встроенных моделей Qwen',
  // те же описания в заглушках
  'Fastest model. Good for quick summaries.': 'Самая быстрая. Подходит для коротких итогов',
  'Balanced model.': 'Баланс качества и скорости',
  'Balanced Qwen model.': 'Качество выше при умеренных требованиях',
  'Real time, optimized for speed': 'В реальном времени, самая быстрая',
  'Smaller size with good accuracy': 'Меньше размер, хорошая точность',
  tokens: 'токенов',
  files: '',
  // «Using {модель} for transcription»: показывается и для нескачанной модели, поэтому «выбрана»
  Using: 'Выбрана модель:',
  'for transcription': '',
  'Summary Language': 'Язык итогов',
  'Pin one language as the default for new meetings. Unpinned languages remain as quick-switch options in the summary generator. Auto uses the dominant transcript language.':
    'Закрепите язык для новых встреч. «Авто» берёт основной язык транскрипта',
  'Click to unset as default': 'Открепить',
  'Click to set as default': 'Сделать языком по умолчанию',
  '＋ Add language': '＋ Добавить язык',
  'Click any language to set it as your default. Max 5 quick-switch options.': 'Нажмите на язык, чтобы закрепить его. Не больше пяти языков',

  // ---------- настройки: бета ----------
  'Beta Features': 'Бета-функции',
  'These features are still being tested. You may encounter issues, and we appreciate your feedback.':
    'Эти функции ещё проверяются и могут работать нестабильно',
  'When disabled, beta features will be hidden. Your existing meetings remain unaffected.':
    'Если выключить, функции скроются. Встречи останутся как есть',
  'Import Audio & Retranscribe': 'Импорт аудио и повторное распознавание',
  'Import audio files to transcribe or retranscribe existing meetings with different language settings.':
    'Распознать аудиофайл с диска или заново распознать встречу с другим языком',

  // ---------- импорт и повторное распознавание ----------
  'Import Audio File': 'Импорт аудио',
  'Import an audio file to create a new meeting with transcripts': 'Выберите аудиофайл, и приложение сделает из него встречу с транскриптом',
  'Select Audio File': 'Выбрать файл',
  'Choose Different File': 'Выбрать другой файл',
  'Validating...': 'Проверяем файл…',
  'Meeting Title': 'Название встречи',
  'Enter meeting title': 'Например, «Созвон с клиентом»',
  'Language selection isn\'t supported for Parakeet. It always uses automatic detection.': 'Parakeet определяет язык сам',
  Import: 'Импортировать',
  'Importing Audio...': 'Импортируем…',
  'Import Failed': 'Импорт не удался',
  'Import Complete': 'Импорт завершён',
  'Import failed': 'Импорт не удался',
  'Import cancelled': 'Импорт отменён',
  'An error occurred during import': 'Во время импорта что-то пошло не так',
  'Drop audio file to import': 'Отпустите файл, чтобы импортировать',
  'Retranscribe Meeting': 'Распознать заново',
  'Re-process the audio with different language settings': 'Приложение заново распознает сохранённый звук встречи',
  'Select a specific language to improve accuracy, or use auto-detect': 'Укажите язык встречи или оставьте автоопределение',
  'Choose a transcription model': 'Выберите модель распознавания',
  'Start Retranscription': 'Распознать',
  'Retranscribing...': 'Распознаём…',
  'Retranscription Failed': 'Не удалось распознать',
  'Retranscription cancelled': 'Распознавание отменено',
  'An error occurred during retranscription': 'Во время распознавания что-то пошло не так',
  'Meeting folder path not available': 'Папка с записью не найдена',

  // ---------- загрузка моделей и первая настройка (тосты) ----------
  'Download complete': 'Загрузка завершена',
  'Downloaded': 'Скачано',
  'Please try again.': 'Попробуйте ещё раз',
  'Download cancelled': 'Загрузка отменена',
  'Retry failed': 'Повтор не удался',
  Enable: 'Разрешить',
  'Please complete setup first': 'Сначала завершите настройку',
  'You need to finish onboarding before you can start recording.': 'Запись станет доступна после первой настройки',

  // ---------- тосты записи и встреч ----------
  'Transcription model not ready': 'Нет модели распознавания',
  'Please download a transcription model before recording.': 'Скачайте модель в настройках, иначе запись будет без текста',
  'Model download in progress': 'Модель ещё скачивается',
  'Please wait for the transcription model to finish downloading before recording.': 'Начните запись, когда загрузка закончится',
  'Recording start timed out — please try again': 'Запись не началась. Попробуйте ещё раз',
  'Failed to save meeting': 'Не удалось сохранить встречу',
  'Could not apply default summary language': 'Язык итогов по умолчанию не применился',
  'The meeting was saved, but the default summary language was not applied.': 'Встреча сохранена. Язык итогов можно выбрать при генерации',
  'Could not detect summary language': 'Не удалось определить язык итогов',
  'The meeting was saved, but Auto could not detect the summary language.': 'Встреча сохранена. Язык итогов можно выбрать при генерации',
  'No microphone available — recording system audio only.': 'Микрофон недоступен. Записывается только звук компьютера',
  'Beta feature disabled': 'Импорт выключен',
  'Enable "Import Audio & Retranscribe" in Settings > Beta to use this feature.': 'Перезапустите Shade: импорт включится сам', // вкладки «Бета» нет, lib/beta-graduation.ts включает флаг при запуске
  'Please drop an audio file': 'Перетащите аудиофайл',
  'Meeting deleted successfully': 'Встреча удалена',
  'All associated data has been removed': 'Транскрипт и итоги удалены',
  'Failed to delete meeting': 'Не удалось удалить встречу',
  'Meeting title updated successfully': 'Название сохранено',
  'Failed to update meeting title': 'Не удалось переименовать встречу',
  'Meeting title cannot be empty': 'Название не может быть пустым',
  'Transcript copied to clipboard': 'Транскрипт скопирован',
  'You are running the latest version': 'Установлена последняя версия',

  // ---------- модели Whisper в «Дополнительно» (lib/whisper.ts оригинала) ----------
  // Карточка модели: «{точность} accuracy», «{скорость} processing» отдельными узлами текста
  accuracy: 'точность',
  processing: 'скорость',
  High: 'Высокая',
  Good: 'Хорошая',
  Decent: 'Приемлемая',
  'Very Fast': 'Очень высокая',
  Fast: 'Высокая',
  Medium: 'Средняя',
  Slow: 'Низкая',
  // Значок сжатия модели
  'Full Precision': 'Без сжатия',
  'Balanced+': 'Сжатая+',
  Balanced: 'Сжатая',
  Standard: 'Обычная',
  // Описания моделей (config.rs ядра, whisper.ts)
  'Highest accuracy, best for important meetings. Slower processing.': 'Самая точная, для важных встреч. Работает медленнее',
  'Best accuracy with improved speed.': 'Высокая точность и скорость',
  'Balanced accuracy and speed. Good for most use cases.': 'Баланс точности и скорости, подходит для большинства встреч',
  'Fast processing with good quality. Great for quick transcription.': 'Быстрая, хорошее качество',
  'Good balance of speed and accuracy.': 'Баланс скорости и точности',
  'Fastest processing, good for real-time use.': 'Самая быстрая, для работы в реальном времени',
  'Quantized tiny model, ~50% faster processing.': 'Сжатая tiny, быстрее примерно в полтора раза',
  'Quantized base model, good speed/accuracy balance.': 'Сжатая base, баланс скорости и точности',
  'Quantized small model, faster than f16 version.': 'Сжатая small, быстрее несжатой',
  'Quantized medium model, professional quality with better speed.': 'Сжатая medium, высокое качество и скорость выше',
  'Quantized large turbo model, best balance.': 'Сжатая large turbo, лучший баланс',
  'Quantized large model, best balance of speed and accuracy.': 'Сжатая large, лучший баланс скорости и точности',
};

/** Подпись модели Whisper «скорость • особенность» (getModelTagline оригинала). */
const TAGLINE_SPEED: Record<string, string> = {
  'Real time': 'В реальном времени',
  'Fast processing': 'Быстрая',
  'Moderate speed': 'Средняя скорость',
  'Slower processing': 'Медленнее',
};
const TAGLINE_FEATURE: Record<string, string> = {
  'Most accurate': 'самая точная',
  'Best accuracy with speed': 'высокая точность и скорость',
  'Professional quality': 'высокое качество',
  'Balanced quality': 'сбалансированное качество',
  'Good accuracy': 'хорошая точность',
  'Fastest option': 'самая быстрая',
};
const TAGLINE_SUFFIX: Record<string, string> = { optimized: 'сжатая', 'ultra fast': 'очень быстрая' };

function tagline(speed: string, feature: string): string | null {
  const [base, suffix] = feature.split(/, (.+)/);
  const s = TAGLINE_SPEED[speed];
  const f = TAGLINE_FEATURE[base];
  if (!s || !f) return null;
  if (!suffix) return `${s} • ${f}`;
  const extra = TAGLINE_SUFFIX[suffix];
  return extra ? `${s} • ${f}, ${extra}` : null;
}

const PATTERNS: Array<[RegExp, (...m: string[]) => string | null]> = [
  [/^(Real time|Fast processing|Moderate speed|Slower processing) • (.+)$/, (_, sp, f) => tagline(sp, f)],
  [/^Supported formats: (.+)$/, (_, f) => `Подходят: ${f}`],
  [/^Using (.+) for transcription$/, (_, n) => `Выбрана модель: ${translate(n) ?? n}`],
  [/^Downloading (.+)\.\.\.$/, (_, n) => `Скачиваем ${n}…`],
  [/^Cancelling (.+)\.\.\.$/, (_, n) => `Отменяем загрузку ${n}…`],
  [/^(.+) download cancelled$/, (_, n) => `Загрузка ${n} отменена`],
  [/^Download of (.+) cancelled$/, (_, n) => `Загрузка ${n} отменена`],
  [/^Model (.+) deleted$/, (_, n) => `Модель ${n} удалена`],
  [/^(.+) deleted$/, (_, n) => `${n} удалена`],
  [/^Model (.+) downloaded!?$/, (_, n) => `Модель ${n} скачана`],
  [/^Model (.+) downloaded successfully$/, (_, n) => `Модель ${n} скачана`],
  [/^Switched to (.+)$/, (_, n) => `Теперь распознаёт ${n}`],
  [/^Failed to (?:download|delete) (.+)$/, (_, n) => `Не получилось: ${n}`],
  [/^Download failed: (.+)$/, (_, n) => `Не удалось скачать ${n}`],
  [/^Import complete! (\d+) segments created\.$/, (_, n) => `Готово, реплик: ${n}`],
  [/^Microphone switched to (.+) for this meeting\.$/, (_, d) => `Микрофон сменился: теперь пишу с «${d}»`],
  [/^Microphone fallback failed for (.+?): (.+)$/, (_, d) => `Не удалось переключиться на «${d}»`],
  [/^Microphone '(.+)' could not be recovered.*$/, (_, d) => `Микрофон «${d}» отключился. Запись идёт без него. Остановите и начните заново`],
  [/^(\d+) transcript segments saved\.$/, (_, n) => `Реплик: ${n}`],
  [/^Step (\d+)$/, (_, n) => `Шаг ${n}`],
  [/^Transcription Model \((.+)\)$/, (_, n) => `Модель распознавания (${n})`],
  [/^Summary Model \((.+)\)$/, (_, n) => `Модель для итогов (${n})`],
  [/^(\d+(?:\.\d+)?) \/ (\d+(?:\.\d+)?) (MiB|MB)$/, (_, a, b) => `${a} из ${b} МБ`],
  [/^(MiB|MB)\/s$/, () => 'МБ/с'],
  [/^~(\d+(?:\.\d+)?) (MiB|MB)$/, (_, a) => `~${a} МБ`],
  [/^(\d+(?:\.\d+)?) (MiB|MB) \/ (\d+(?:\.\d+)?) (MiB|MB)$/, (_, a, _u, b) => `${a} из ${b} МБ`],
  [/^(\d+(?:\.\d+)?) (MiB|MB)\/s$/, (_, a) => `${a} МБ/с`],
  [/^(\w+) files$/, (_, f) => f],
  [/^(.+) \(Fast\)$/, (_, n) => `${n}, быстрая`],
  [/^(.+) \(Balanced\)$/, (_, n) => `${n}, сбалансированная`],
  [/^(.+) \(High Quality\)$/, (_, n) => `${n}, высокое качество`],
  [/^(.+) ready!$/, (_, n) => `${n}: готово`],
  [/^(\d+(?:\.\d+)?) MiB \/ (\d+(?:\.\d+)?) MiB$/, (_, a, b) => `${a} из ${b} МБ`],
];

/**
 * Перевод строки оригинала или null, если перевода нет. В английском режиме оригинал уже
 * по-английски и остаётся как есть.
 */
export function translate(text: string): string | null {
  const key = text.replace(/\s+/g, ' ').trim();
  if (!key) return null;
  if (getLang() !== 'ru') return null;
  if (key in EXACT) return EXACT[key];
  for (const [re, fn] of PATTERNS) {
    const m = key.match(re);
    if (m) {
      const out = fn(...m);
      if (out != null) return out;
    }
  }
  return null;
}

/** Есть ли в строке латиница, похожая на непереведённый текст интерфейса. */
export function looksUntranslated(text: string): boolean {
  return /[A-Za-z]{3,}\s+[A-Za-z]{3,}/.test(text) && !/[А-Яа-яЁё]/.test(text);
}
