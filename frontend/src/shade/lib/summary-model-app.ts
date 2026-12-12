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
};

export const modelQueue = createModelQueue(summaryModelDeps);

export const checkSummaryModel = () => summaryReadiness(summaryModelDeps);

/** Итоги встречи начались не со страницы (после загрузки модели): страница, если открыта, следит за ними. */
export const SUMMARY_STARTED_EVENT = 'shade:summary-started';
export function announceSummaryStarted(meetingId: string) {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(SUMMARY_STARTED_EVENT, { detail: { meetingId } }));
}
