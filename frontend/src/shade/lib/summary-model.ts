// Готова ли модель итогов, до того как просить ядро. Встроенная модель не скачана или ещё
// качается: это не ошибка, а состояние с действием «Скачать модель итогов, N МБ»; когда
// загрузка закончится, итоги встреч из очереди начнутся сами (пока приложение открыто,
// страница встречи может быть уже закрыта).
//
// Ядро: builtin_ai_get_model_info (статус и размер), builtin_ai_download_model (загрузка с
// продолжением с того же места), событие builtin-ai-download-progress (status downloading,
// completed, error, cancelled). Облако и Ollama здесь не проверяются: их отказ приходит
// от ядра и разбирается классами (summary-error.ts).

export type Readiness =
  | { kind: 'ready'; provider: string; model: string }
  | { kind: 'no-model' }
  | { kind: 'missing'; model: string; sizeMb: number }
  | { kind: 'downloading'; model: string; sizeMb: number; progress: number | null };

export interface DownloadEvent {
  model?: string;
  progress?: number;
  status?: string;
  error?: string;
}

export interface SummaryModelDeps {
  invoke: <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
  listen: (event: string, fn: (payload: DownloadEvent) => void) => Promise<() => void>;
}

interface ModelInfoLike {
  status?: { type?: string; progress?: number } | string | null;
  size_mb?: number;
}

function statusType(info: ModelInfoLike | null): string {
  const s = info?.status;
  if (!s) return 'not_downloaded';
  if (typeof s === 'string') return s.toLowerCase();
  return String(s.type ?? 'not_downloaded').toLowerCase();
}

/** Что с моделью итогов сейчас. Ошибка ядра здесь не прячется: её разберёт вызывающий. */
export async function summaryReadiness(deps: SummaryModelDeps): Promise<Readiness> {
  const config = await deps.invoke<{ provider?: string; model?: string } | null>('api_get_model_config');
  if (!config?.provider || !config?.model) return { kind: 'no-model' };
  if (config.provider !== 'builtin-ai') return { kind: 'ready', provider: config.provider, model: config.model };

  const info = await deps.invoke<ModelInfoLike | null>('builtin_ai_get_model_info', { modelName: config.model });
  if (!info) return { kind: 'no-model' }; // модели нет в списке ядра: выбрать другую в настройках
  const sizeMb = Math.round(info.size_mb ?? 0);
  const type = statusType(info);
  if (type === 'available') return { kind: 'ready', provider: config.provider, model: config.model };
  if (type === 'downloading') {
    const p = typeof info.status === 'object' && info.status ? info.status.progress : undefined;
    return { kind: 'downloading', model: config.model, sizeMb, progress: typeof p === 'number' ? p : null };
  }
  // not_downloaded, corrupted (недокачанный файл после перезапуска), error
  return { kind: 'missing', model: config.model, sizeMb };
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

  async function attach() {
    if (unlisten) return;
    unlisten = await deps.listen('builtin-ai-download-progress', (e) => {
      if (model && e.model && e.model !== model) return;
      const status = (e.status ?? '').toLowerCase();
      if (status === 'downloading') set({ kind: 'downloading', progress: typeof e.progress === 'number' ? e.progress : null });
      else if (status === 'completed') {
        set({ kind: 'done' });
        const runs = [...waiting.values()];
        waiting.clear();
        runs.forEach((run) => run());
      } else if (status === 'error') set({ kind: 'failed', error: e.error ?? 'download failed' });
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
    async download(forModel: string) {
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
        set({ kind: 'failed', error: msg });
      }
    },
    state: () => state,
    subscribe(fn: Listener) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}

export type ModelQueue = ReturnType<typeof createModelQueue>;
