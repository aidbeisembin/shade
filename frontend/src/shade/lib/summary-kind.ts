// Итоги встречи для пересборки после замены текста (english-heard.ts). Отдельно от meeting.ts: без
// Tauri, чтобы тест не зависел от подмены ядра в соседних.

/** Статусы ядра, пока итоги собираются (api_get_summary). */
export const PROCESSING = ['processing', 'pending', 'started', 'running', 'summarizing', 'regenerating'];

export interface SummaryReply {
  status: string;
  data?: unknown;
  error?: string | null;
}

export type SummaryKind = 'none' | 'auto' | 'keep';

/**
 * Правило владельца: итог пересобирается сам, только если человек его не правил. `none` - итогов нет;
 * `auto` - собраны ядром и не правлены: в них есть `english_cache` (summary/service.rs,
 * build_summary_result_json), а редактор итогов пишет `{summary_json, markdown}` без него; `keep` -
 * правлены или не понять (старые итоги без поля, сборка идёт сейчас): не трогаем, предлагаем
 * «Обновить итоги». `visible` - видимый текст итогов (meeting.ts, summaryToMarkdown).
 */
export function summaryKindOf(res: SummaryReply | null | undefined, visible: (data: unknown) => string | null): SummaryKind {
  if (!res) return 'none';
  const status = (res.status || '').toLowerCase();
  if (PROCESSING.includes(status)) return 'keep';
  if (status === 'failed' || status === 'error') return 'none';
  if (!visible(res.data)) return 'none';
  let data = res.data;
  if (typeof data === 'string') {
    try {
      data = JSON.parse(data);
    } catch {
      return 'keep';
    }
  }
  const obj = data && typeof data === 'object' ? (data as Record<string, unknown>) : {};
  return 'english_cache' in obj && !('summary_json' in obj) ? 'auto' : 'keep';
}
