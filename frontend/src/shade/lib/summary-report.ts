// Отказ итогов, о которых попросил человек: класс ошибки (summary-error.ts) уходит в
// статистику событием app_summary_failed (по тем же правилам согласия, что app_summary_ready)
// и запоминается для отзыва: «Как вам Shade?» приложит класс последней ошибки итогов.
// Ни сырая строка ядра, ни текст встречи сюда не попадают: только класс из закрытого списка.
'use client';

import { track } from './stats';
import { isSummaryErrorClass, type SummaryErrorClass } from './summary-error';

/** Новый ключ localStorage: { cls, at }. Старые ключи не трогаются. */
export const LAST_ERROR_KEY = 'shade.summary.lastError';
/** Отзыв прикладывает класс, если ошибка была не раньше, чем столько назад. */
export const LAST_ERROR_TTL_MS = 14 * 24 * 60 * 60_000;

type Store = Pick<Storage, 'getItem' | 'setItem'> | null;

function storage(): Store {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

export function rememberSummaryError(cls: SummaryErrorClass, now = Date.now(), store: Store = storage()) {
  try {
    store?.setItem(LAST_ERROR_KEY, JSON.stringify({ cls, at: now }));
  } catch {
    // нет места или хранилище закрыто: отзыв уйдёт без класса
  }
}

export function lastSummaryError(now = Date.now(), store: Store = storage()): SummaryErrorClass | null {
  try {
    const v = JSON.parse(store?.getItem(LAST_ERROR_KEY) ?? 'null') as { cls?: unknown; at?: unknown } | null;
    if (!v || !isSummaryErrorClass(v.cls) || typeof v.at !== 'number') return null;
    return now - v.at <= LAST_ERROR_TTL_MS ? v.cls : null;
  } catch {
    return null;
  }
}

/** Итоги не получились: статистика (если включена) и метка для отзыва. */
export function reportSummaryFailure(cls: SummaryErrorClass) {
  rememberSummaryError(cls);
  track('app_summary_failed', { cls });
}
