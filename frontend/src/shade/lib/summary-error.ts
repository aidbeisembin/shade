// Классы ошибок итогов: вместо сырой строки ядра человек видит, что случилось и одно
// действие. Сырая строка остаётся в «Подробнее» (её можно скопировать для отзыва).
//
// Класс считается по сырой строке ядра (summary_processes.error или ошибка команды) и
// провайдеру итогов. Строки ядра английские и устойчивые; новые случаи добавляются строкой
// в RULES и текстом в strings.ts (summaryErr*). Незнакомое: unknown, действие «Повторить».
// Тот же класс уходит в статистику (app_summary_failed) и в отзыв, без сырой строки и
// без текста встречи (stats.ts, feedback/store.ts).

export const SUMMARY_ERROR_CLASSES = [
  'model_missing', // встроенная модель не скачана или ещё качается
  'no_model', // модель итогов не выбрана
  'no_key', // облако без ключа
  'bad_key', // облако не приняло ключ (401/403)
  'offline', // облако недоступно: нет сети
  'ollama_down', // Ollama не отвечает
  'provider_error', // облако ответило ошибкой (лимит, перегрузка, 5xx)
  'timeout', // модель не ответила за отведённое время
  'empty_answer', // модель ответила пустым текстом (только рассуждение или заголовок) и после повтора
  'engine_failed', // встроенная модель остановилась (не загрузилась, упала, не хватило памяти)
  'no_text', // в транскрипте нет текста
  'busy', // база занята
  'unknown',
] as const;
export type SummaryErrorClass = (typeof SUMMARY_ERROR_CLASSES)[number];

/**
 * Одно действие на карточке ошибки. Человек модель не выбирает и в настройки не идёт:
 * «Повторить» после отказа облака делает итоги встроенной моделью, после отказа встроенной
 * повторяет её (не скачана: скачает). Нет текста встречи: действия нет.
 */
export type SummaryErrorAction = 'retry' | 'none';

export const ACTION_OF: Record<SummaryErrorClass, SummaryErrorAction> = {
  model_missing: 'retry',
  no_model: 'retry',
  no_key: 'retry',
  bad_key: 'retry',
  offline: 'retry',
  ollama_down: 'retry',
  provider_error: 'retry',
  timeout: 'retry',
  empty_answer: 'retry',
  engine_failed: 'retry',
  no_text: 'none',
  busy: 'retry',
  unknown: 'retry',
};

/** Отказы выбранной в настройках модели, после которых итоги делает встроенная модель на Mac. */
export const LOCAL_FALLBACK: readonly SummaryErrorClass[] = ['no_model', 'no_key', 'bad_key', 'offline', 'ollama_down', 'provider_error'];
export const fallsBackToLocal = (cls: SummaryErrorClass) => LOCAL_FALLBACK.includes(cls);

const CLOUD = ['openai', 'claude', 'groq', 'openrouter', 'custom-openai'];

/** Сетевой отказ: строки reqwest и ОС. */
const NETWORK = /error sending request|dns error|tcp connect error|connection refused|network is unreachable|could not resolve|failed to lookup address|os error (?:8|50|51|60|61|65)\b/i;

type Rule = [SummaryErrorClass, RegExp];

// Порядок важен: первое совпадение. Строки ядра: summary/service.rs, processor.rs,
// llm_client.rs, summary_engine/client.rs и sidecar.rs; интерфейса: lib/meeting.ts.
const RULES: Rule[] = [
  ['no_text', /no transcript text|nothing to summari[sz]e|SHADE_NO_TEXT/i],
  ['model_missing', /model file not found|please download the model|model file is incomplete|still downloading|SHADE_MODEL_MISSING/i],
  ['no_model', /model not configured|no rows returned|no built-in ai model selected|unknown model:/i],
  ['no_key', /api key not found|failed to retrieve api key|SHADE_NO_KEY/i],
  ['bad_key', /status 401|status 403|invalid[_ ]api[_ ]key|incorrect api key|invalid x-api-key|authentication_error|invalid api key format/i],
  ['empty_answer', /no visible (?:summary )?content|unterminated reasoning marker|completed without visible content/i],
  ['timeout', /timed out|timeout/i],
  ['busy', /database is locked/i],
  ['engine_failed', /sidecar|llama-helper|llama_decode|failed to eval|failed to load model|unable to load model|unable to create the llama_context|generation failed|process may have crashed/i],
  ['provider_error', /llm api request failed with status|status 429|status 5\d\d|rate limit|overloaded|quota/i],
];

export interface ClassifyContext {
  /** Провайдер итогов из настроек: builtin-ai, ollama, openai, claude, ... */
  provider?: string | null;
}

/** Класс ошибки итогов по сырой строке ядра. Пустая строка: unknown. */
export function classifySummaryError(raw: string | null | undefined, ctx: ClassifyContext = {}): SummaryErrorClass {
  const text = String(raw ?? '').trim();
  if (!text) return 'unknown';
  for (const [cls, re] of RULES) {
    if (cls === 'timeout' && NETWORK.test(text)) continue; // «connect timeout» у облака это сеть
    if (re.test(text)) return cls;
  }
  if (NETWORK.test(text)) {
    const provider = (ctx.provider ?? '').toLowerCase();
    if (provider === 'ollama' || /11434|ollama/i.test(text)) return 'ollama_down';
    if (CLOUD.includes(provider) || !provider || /https:\/\//i.test(text)) return 'offline';
    return 'offline';
  }
  if (/ollama/i.test(text)) return 'ollama_down';
  return 'unknown';
}

/** Действие для класса. */
export function summaryErrorAction(cls: SummaryErrorClass): SummaryErrorAction {
  return ACTION_OF[cls];
}

export function isSummaryErrorClass(x: unknown): x is SummaryErrorClass {
  return typeof x === 'string' && (SUMMARY_ERROR_CLASSES as readonly string[]).includes(x);
}
