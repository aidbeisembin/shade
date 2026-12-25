// Русские тексты уведомлений, которые общие хуки (запись, импорт, загрузка моделей) отправляют
// в toast.* по-английски. Подменяются при показе в углу (lib/toasts.tsx). Ключ: английский текст
// без лишних пробелов. Строки нет в словаре: показывается как есть. Новую строку в хуке и лишнюю
// здесь ловит legacy-i18n.test.ts.

import { getLang } from './lang';

const EXACT: Record<string, string> = {
  // ---------- запись ----------
  'Please complete setup first': 'Сначала завершите настройку',
  'You need to finish onboarding before you can start recording.': 'Запись станет доступна после первой настройки',
  'Transcription model not ready': 'Нет модели распознавания',
  'Please download a transcription model before recording.': 'Скачайте модель в настройках, иначе запись будет без текста',
  'Model download in progress': 'Модель ещё скачивается',
  'Please wait for the transcription model to finish downloading before recording.': 'Начните запись, когда загрузка закончится',
  'Recording start timed out — please try again': 'Запись не началась. Попробуйте ещё раз',
  'No microphone available — recording system audio only.': 'Микрофон недоступен. Записывается только звук компьютера',
  'Failed to save meeting': 'Не удалось сохранить встречу',
  'Unknown error': 'Неизвестная ошибка',

  // ---------- язык итогов ----------
  'Could not apply default summary language': 'Язык итогов по умолчанию не применился',
  'The meeting was saved, but the default summary language was not applied.': 'Встреча сохранена. Язык итогов можно выбрать при генерации',
  'Could not detect summary language': 'Не удалось определить язык итогов',
  'The meeting was saved, but Auto could not detect the summary language.': 'Встреча сохранена. Язык итогов можно выбрать при генерации',

  // ---------- импорт и транскрипт ----------
  'Beta feature disabled': 'Импорт выключен',
  'Enable "Import Audio & Retranscribe" in Settings > Beta to use this feature.': 'Перезапустите Shade: импорт включится сам', // вкладки «Бета» нет, lib/beta-graduation.ts включает флаг при запуске
  'Please drop an audio file': 'Перетащите аудиофайл',
  'Import cancelled': 'Импорт отменён', // текст ошибки ядра (audio/import.rs)
  'Transcript copied to clipboard': 'Транскрипт скопирован',
};

const PATTERNS: Array<[RegExp, (...m: string[]) => string]> = [
  [/^Supported formats: (.+)$/, (_, f) => `Подходят: ${f}`],
  [/^Model (.+) downloaded!?$/, (_, n) => `Модель ${n} скачана`],
  [/^Download failed: (.+)$/, (_, n) => `Не удалось скачать ${n}`],
  // Ошибки ядра: «Failed to delete meeting: …», «Failed to download model: …»
  [/^Failed to (?:download|delete) (.+)$/, (_, n) => `Не получилось: ${n}`],
  [/^Microphone switched to (.+) for this meeting\.$/, (_, d) => `Микрофон сменился: теперь пишу с «${d}»`],
  [/^Microphone fallback failed for (.+?): (.+)$/, (_, d) => `Не удалось переключиться на «${d}»`],
  [/^Microphone '(.+)' could not be recovered.*$/, (_, d) => `Микрофон «${d}» отключился. Запись идёт без него. Остановите и начните заново`],
];

/** Точные строки словаря: тест сверяет их с тем, что хуки действительно отправляют. */
export const TOAST_TEXTS = Object.keys(EXACT);

/** Русский текст уведомления или null, если перевода нет. В английском интерфейсе всегда null. */
export function translate(text: string): string | null {
  const key = text.replace(/\s+/g, ' ').trim();
  if (!key || getLang() !== 'ru') return null;
  if (Object.hasOwn(EXACT, key)) return EXACT[key];
  for (const [re, fn] of PATTERNS) {
    const m = key.match(re);
    if (m) return fn(...m);
  }
  return null;
}
