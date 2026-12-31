// «Чем делать итоги» (Настройки → Итоги, чистка настроек 04.12.2026): свой экран поверх тех же
// команд ядра, что были у секции исходного интерфейса.
// Здесь только чистые функции: готов ли выбор, какую модель взять, что уходит в ядро. Исполняет
// summary-setup-app.ts.
//
// Сохраняется сразу, без кнопки «Сохранить», но только полный выбор: облаку нужен ключ, своему
// серверу адрес и модель, всем модель. Неполный выбор живёт на экране, итоги до тех пор делает
// прежний (так и написано в подписи). Ключ уходит в ядро при выходе из поля или по Enter.

export type Provider = 'builtin-ai' | 'ollama' | 'claude' | 'openai' | 'groq' | 'openrouter' | 'custom-openai';

/** Порядок в выборе: сначала то, что работает на Mac, потом облако, свой сервер последним. */
export const PROVIDERS: readonly Provider[] = ['builtin-ai', 'ollama', 'claude', 'openai', 'groq', 'openrouter', 'custom-openai'];

/** Облако: без ключа не работает. Текст встречи уходит наружу. */
export const CLOUD: readonly Provider[] = ['claude', 'openai', 'groq', 'openrouter'];

export const isProvider = (v: unknown): v is Provider => typeof v === 'string' && (PROVIDERS as readonly string[]).includes(v);
export const needsKey = (p: Provider) => CLOUD.includes(p);
/** Текст встречи уходит с Mac: облако и свой сервер (он может быть где угодно). */
export const leavesMac = (p: Provider) => CLOUD.includes(p) || p === 'custom-openai';

/** Запасные списки моделей, если ядро не отдало список (те же, что у оригинала). */
export const FALLBACK_MODELS: Partial<Record<Provider, readonly string[]>> = {
  openai: ['gpt-4o', 'gpt-4o-mini', 'gpt-4-turbo', 'gpt-4', 'gpt-3.5-turbo', 'o1', 'o1-mini', 'o3', 'o3-mini'],
  claude: ['claude-sonnet-4-5-20250929', 'claude-haiku-4-5-20251001', 'claude-opus-4-5-20251101', 'claude-3-5-sonnet-latest'],
  groq: ['llama-3.3-70b-versatile', 'llama-3.1-70b-versatile', 'mixtral-8x7b-32768', 'gemma2-9b-it'],
};

/** Свой сервер: поля как в `api_get_custom_openai_config`. Тонкие настройки на экране не правятся, но сохраняются. */
export interface CustomServer {
  endpoint: string;
  model: string;
  apiKey: string;
  maxTokens: number | null;
  temperature: number | null;
  topP: number | null;
}

export const EMPTY_CUSTOM: CustomServer = { endpoint: '', model: '', apiKey: '', maxTokens: null, temperature: null, topP: null };

/** Выбор на экране. */
export interface SummaryDraft {
  provider: Provider;
  model: string;
  /** Ключ облака (у каждого облака свой, ядро хранит их отдельно). */
  apiKey: string;
  /** Адрес Ollama; пусто - на этом Mac. */
  ollamaEndpoint: string;
  custom: CustomServer;
}

/** Что сохранено в ядре (`api_get_model_config`). */
export interface SavedSummary {
  provider: Provider;
  model: string;
  whisperModel: string;
  ollamaEndpoint: string | null;
}

export type DraftStatus = 'ready' | 'needKey' | 'needModel' | 'needEndpoint' | 'badEndpoint';

/** Адрес http(s); пустой адрес Ollama допустим (на этом Mac). */
export function validUrl(s: string): boolean {
  try {
    const u = new URL(s.trim());
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

export function draftStatus(d: SummaryDraft): DraftStatus {
  if (d.provider === 'custom-openai') {
    if (!d.custom.endpoint.trim()) return 'needEndpoint';
    if (!validUrl(d.custom.endpoint)) return 'badEndpoint';
    return d.custom.model.trim() ? 'ready' : 'needModel';
  }
  if (d.provider === 'ollama' && d.ollamaEndpoint.trim() && !validUrl(d.ollamaEndpoint)) return 'badEndpoint';
  if (needsKey(d.provider) && !d.apiKey.trim()) return 'needKey';
  return d.model.trim() ? 'ready' : 'needModel';
}

/** Модели для выбора: список ядра, без него запасной; у встроенной, Ollama и OpenRouter запасного нет. */
export function modelsFor(provider: Provider, fetched: readonly string[] | null): readonly string[] {
  if (fetched && fetched.length) return fetched;
  return FALLBACK_MODELS[provider] ?? [];
}

/**
 * Модель при смене способа: последняя выбранная у этого способа (`providerModelMap` оригинала),
 * если она есть в списке (или списка ещё нет); иначе первая из списка; ничего - пусто (выберет человек).
 * У встроенной только скачанная (`available`), первая по списку, как у оригинала.
 */
export function pickModel(provider: Provider, list: readonly string[], remembered: Record<string, string>, available?: readonly string[]): string {
  const last = remembered[provider];
  if (provider === 'builtin-ai') {
    // Встроенная: только скачанная, иначе итоги не соберутся; выберет список (первая скачанная)
    if (last && available?.includes(last)) return last;
    return available?.[0] ?? '';
  }
  // Список ещё не пришёл (Ollama, OpenRouter): берём запомненную, список её подтвердит или нет
  if (last && (list.length === 0 || list.includes(last))) return last;
  return list[0] ?? '';
}

/** Аргументы команд ядра для готового выбора. Ключ облака уходит только у облака. */
export function savePayload(d: SummaryDraft, whisperModel: string) {
  const custom = d.provider === 'custom-openai';
  const config = {
    provider: d.provider,
    model: custom ? d.custom.model.trim() : d.model.trim(),
    whisperModel,
    apiKey: needsKey(d.provider) ? d.apiKey.trim() || null : null,
    ollamaEndpoint: d.provider === 'ollama' ? d.ollamaEndpoint.trim() || null : null,
  };
  const customArgs = custom
    ? {
        endpoint: d.custom.endpoint.trim(),
        apiKey: d.custom.apiKey.trim() || null,
        model: d.custom.model.trim(),
        maxTokens: d.custom.maxTokens,
        temperature: d.custom.temperature,
        topP: d.custom.topP,
      }
    : null;
  return { config, customArgs };
}

/** Совпадает ли готовый выбор с сохранённым (тогда в ядро ничего не уходит). Ключ и свой сервер сравнивает вызывающий. */
export function sameAsSaved(d: SummaryDraft, saved: SavedSummary | null): boolean {
  if (!saved || saved.provider !== d.provider) return false;
  if (d.provider === 'custom-openai') return false;
  if (d.provider === 'ollama' && (saved.ollamaEndpoint ?? '') !== d.ollamaEndpoint.trim()) return false;
  return saved.model === d.model.trim();
}

/** Название встроенной модели без пометки в скобках: «Gemma 3 1B (Fast)» → «Gemma 3 1B». */
export function builtinTitle(displayName: string): string {
  return displayName.replace(/\s*\([^)]*\)\s*$/, '').trim() || displayName;
}

/** Встроенные модели от самой точной к самой простой (владелец 28.12.2026); незнакомые в конце, как у ядра. */
const BEST_FIRST = ['qwen3.5:4b', 'gemma3:4b', 'qwen3.5:2b', 'gemma3:1b'];

export function bestFirst<T extends { name: string }>(models: readonly T[]): T[] {
  const place = (m: T) => (BEST_FIRST.includes(m.name) ? BEST_FIRST.indexOf(m.name) : BEST_FIRST.length);
  return [...models].sort((a, b) => place(a) - place(b));
}

/** Состояние встроенной модели из `builtin_ai_list_models`. */
export type BuiltinStatus = 'not_downloaded' | 'downloading' | 'available' | 'corrupted' | 'error';

/** Справа в строке встроенной модели одно действие. Выбрать можно только скачанную. */
export function builtinSide(status: BuiltinStatus, selected: boolean): 'download' | 'cancel' | 'delete' | 'none' {
  if (status === 'downloading') return 'cancel';
  if (status === 'available') return selected ? 'none' : 'delete';
  return 'download';
}
