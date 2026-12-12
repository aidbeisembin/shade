// Чем делать итоги, до того как просить ядро. Человек модель не выбирает и ничего не жмёт:
// - модель не выбрана или её нет в списке ядра: встроенная, рекомендованная ядром;
// - облако без ключа: встроенная (текст встречи не уходит наружу, итоги всё равно будут);
// - встроенная не скачана или качается: это не ошибка, загрузка начинается сама, итоги
//   встреч из очереди начинаются, когда файл скачан (пока приложение открыто).
// Настройки при этом не меняются: подмена только на этот запуск.
//
// Ядро: api_get_model_config, api_get_api_key, builtin_ai_get_recommended_model,
// builtin_ai_get_model_info (статус и размер), builtin_ai_download_model (продолжает
// недокачанный файл), событие builtin-ai-download-progress (downloading, completed, error,
// cancelled). Отказ облака после запуска разбирается классами (summary-error.ts), и страница
// переходит на встроенную модель (meeting.ts).

/** Почему итоги делает встроенная модель, а не выбранная в настройках. */
export type LocalReason = 'no-model' | 'no-key' | 'cloud-failed';

export type Readiness =
  | { kind: 'ready'; provider: string; model: string; local?: LocalReason }
  | { kind: 'missing'; model: string; sizeMb: number; local?: LocalReason }
  | { kind: 'downloading'; model: string; sizeMb: number; progress: number | null; local?: LocalReason };

export interface DownloadEvent {
  model?: string;
  progress?: number;
  status?: string;
  error?: string;
}

export interface SummaryModelDeps {
  invoke: <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
  listen: (event: string, fn: (payload: DownloadEvent) => void) => Promise<() => void>;
  /** Повторить загрузку позже: без сети ждать её, иначе через паузу. Нет: не повторять. */
  retryLater?: (run: () => void, attempt: number) => void;
}

interface ModelInfoLike {
  status?: { type?: string; progress?: number } | string | null;
  size_mb?: number;
}

/** Без ключа работают: встроенная, Ollama, свой адрес (ключ в его настройках). */
const KEYLESS = ['builtin-ai', 'ollama', 'custom-openai'];
export const FALLBACK_MODEL = 'qwen3.5:4b';
const BUILTIN = 'builtin-ai';

function statusType(info: ModelInfoLike | null): string {
  const s = info?.status;
  if (!s) return 'not_downloaded';
  if (typeof s === 'string') return s.toLowerCase();
  return String(s.type ?? 'not_downloaded').toLowerCase();
}

async function quiet<T>(p: Promise<T>): Promise<T | null> {
  try {
    return await p;
  } catch {
    return null;
  }
}

async function recommended(deps: SummaryModelDeps): Promise<string> {
  return (await quiet(deps.invoke<string>('builtin_ai_get_recommended_model'))) || FALLBACK_MODEL;
}

/** Встроенная модель: та, что в настройках, если ядро её знает, иначе рекомендованная. */
async function builtin(deps: SummaryModelDeps, preferred: string | null, local?: LocalReason): Promise<Readiness> {
  let model = preferred || (await recommended(deps));
  let info = await quiet(deps.invoke<ModelInfoLike | null>('builtin_ai_get_model_info', { modelName: model }));
  if (!info) {
    const rec = await recommended(deps);
    if (rec !== model) {
      model = rec;
      info = await quiet(deps.invoke<ModelInfoLike | null>('builtin_ai_get_model_info', { modelName: model }));
    }
    local = local ?? 'no-model';
  }
  const sizeMb = Math.round(info?.size_mb ?? 0);
  const type = statusType(info);
  const extra = local ? { local } : {};
  if (type === 'available') return { kind: 'ready', provider: BUILTIN, model, ...extra };
  if (type === 'downloading') {
    const p = typeof info?.status === 'object' && info.status ? info.status.progress : undefined;
    return { kind: 'downloading', model, sizeMb, progress: typeof p === 'number' ? p : null, ...extra };
  }
  // not_downloaded, corrupted (недокачанный файл после перезапуска), error
  return { kind: 'missing', model, sizeMb, ...extra };
}

/** Чем делать итоги сейчас. local: сразу встроенная (облако только что не ответило). */
export async function summaryReadiness(deps: SummaryModelDeps, opts: { local?: boolean } = {}): Promise<Readiness> {
  const config = await quiet(deps.invoke<{ provider?: string; model?: string } | null>('api_get_model_config'));
  const provider = config?.provider || null;
  const model = config?.model || null;
  const ownBuiltin = provider === BUILTIN ? model : null;
  if (opts.local) return builtin(deps, ownBuiltin, provider === BUILTIN ? undefined : 'cloud-failed');
  if (!provider || !model) return builtin(deps, null, 'no-model');
  if (provider === BUILTIN) return builtin(deps, model);
  if (!KEYLESS.includes(provider)) {
    const key = await quiet(deps.invoke<string>('api_get_api_key', { provider }));
    if (!key || !key.trim()) return builtin(deps, null, 'no-key');
  }
  return { kind: 'ready', provider, model };
}

// ---------- очередь «итоги после загрузки» ----------

type Listener = (state: DownloadState) => void;
export type DownloadState =
  | { kind: 'idle' }
  | { kind: 'downloading'; progress: number | null }
  | { kind: 'done' }
  | { kind: 'failed'; error: string };

export function createModelQueue(deps: SummaryModelDeps) {
  const waiting = new Map<string, () => void>(); // meetingId → запуск итогов
  const listeners = new Set<Listener>();
  let state: DownloadState = { kind: 'idle' };
  let unlisten: (() => void) | null = null;
  let model: string | null = null;

  const set = (next: DownloadState) => {
    state = next;
    listeners.forEach((fn) => fn(next));
  };

  // Загрузка оборвалась: пока есть кому ждать, повторить сами (без сети: когда она вернётся).
  // Три неудачи подряд при сети: карточка «не скачалась» с «Повторить».
  const MAX_AUTO_RETRIES = 3;
  let failures = 0;
  let retryPending = false; // ядро шлёт и событие error, и отказ команды: считать один раз
  const failed = (error: string) => {
    if (retryPending) return;
    failures += 1;
    if (deps.retryLater && model && waiting.size > 0 && failures <= MAX_AUTO_RETRIES) {
      const forModel = model;
      set({ kind: 'downloading', progress: state.kind === 'downloading' ? state.progress : null });
      retryPending = true;
      deps.retryLater(() => void start(forModel), failures);
      return;
    }
    set({ kind: 'failed', error });
  };

  async function start(forModel: string) {
    retryPending = false;
    model = forModel;
    await attach();
    set({ kind: 'downloading', progress: state.kind === 'downloading' ? state.progress : null });
    try {
      await deps.invoke('builtin_ai_download_model', { modelName: forModel });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      // «уже качается»: не ошибка, ждём событий той загрузки
      if (/already in progress/i.test(msg)) return;
      if (/^CANCELLED:/.test(msg)) return set({ kind: 'idle' });
      failed(msg);
    }
  }

  async function attach() {
    if (unlisten) return;
    unlisten = await deps.listen('builtin-ai-download-progress', (e) => {
      if (model && e.model && e.model !== model) return;
      const status = (e.status ?? '').toLowerCase();
      if (status === 'downloading') set({ kind: 'downloading', progress: typeof e.progress === 'number' ? e.progress : null });
      else if (status === 'completed') {
        failures = 0;
        set({ kind: 'done' });
        const runs = [...waiting.values()];
        waiting.clear();
        runs.forEach((run) => run());
      } else if (status === 'error') failed(e.error ?? 'download failed');
      else if (status === 'cancelled') set({ kind: 'idle' });
    });
  }

  return {
    /** Итоги встречи начнутся сами, когда модель скачается. Повторный вызов для той же встречи заменяет запуск. */
    async wait(meetingId: string, forModel: string, run: () => void) {
      model = forModel;
      waiting.set(meetingId, run);
      await attach();
    },
    /** Встреча ждёт модель. */
    isWaiting: (meetingId: string) => waiting.has(meetingId),
    forget: (meetingId: string) => waiting.delete(meetingId),
    /** Начать загрузку (ядро продолжит недокачанный файл). Ошибка приходит событием, а не исключением. */
    /** Начать загрузку (ядро продолжит недокачанный файл). Человек нажал «Повторить»: счёт неудач заново. */
    async download(forModel: string, opts: { manual?: boolean } = {}) {
      if (opts.manual) failures = 0;
      await start(forModel);
    },
    state: () => state,
    subscribe(fn: Listener) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}

export type ModelQueue = ReturnType<typeof createModelQueue>;
