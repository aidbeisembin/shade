// Настоящие зависимости для summary-model.ts: команды ядра и событие загрузки модели.
// Очередь одна на приложение: страница встречи может закрыться, итоги начнутся всё равно.
'use client';

import { invoke } from '@tauri-apps/api/core';
import { createModelQueue, summaryReadiness, type SummaryModelDeps } from './summary-model';

export const summaryModelDeps: SummaryModelDeps = {
  invoke: (cmd, args) => invoke(cmd, args),
  async listen(event, fn) {
    const { listen } = await import('@tauri-apps/api/event');
    return listen(event, (e) => fn((e.payload ?? {}) as never));
  },
  retryLater(run, attempt) {
    if (typeof window === 'undefined') return;
    if (navigator.onLine === false) {
      window.addEventListener('online', () => run(), { once: true });
      return;
    }
    setTimeout(run, RETRY_DELAYS_MS[attempt - 1] ?? 60_000);
  },
};

/** Пауза перед повтором загрузки модели при сети: 5 с, 20 с, минута. */
const RETRY_DELAYS_MS = [5_000, 20_000, 60_000];

export const modelQueue = createModelQueue(summaryModelDeps);

export const checkSummaryModel = (opts: { local?: boolean } = {}) => summaryReadiness(summaryModelDeps, opts);

/** Итоги встречи начались не со страницы (после загрузки модели): страница, если открыта, следит за ними. */
export const SUMMARY_STARTED_EVENT = 'shade:summary-started';
export function announceSummaryStarted(meetingId: string) {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(SUMMARY_STARTED_EVENT, { detail: { meetingId } }));
}
