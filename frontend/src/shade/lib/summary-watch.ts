// Итоги готовятся, а человек вернулся на главную: строка сама узнаёт, что они готовы. Страница
// встречи следит за ними только пока открыта, а список читал состояние один раз, и спиннер
// «Готовим итоги» крутился, пока не зайдёшь во встречу (владелец 28.12.2026).
// Без Tauri и React: чтение состояния передаёт экран (pages/Home.tsx).

import { PROCESSING } from './summary-kind';

/** Как часто главная спрашивает ядро, пока в списке есть встреча со спиннером. */
export const SUMMARY_WATCH_MS = 3000;

/**
 * Встречи, у которых итоги больше не готовятся: вышли, не вышли или отменены. Ядро не ответило:
 * встреча остаётся ждать следующего раза.
 */
export async function finishedSummaries(ids: readonly string[], status: (id: string) => Promise<string>): Promise<string[]> {
  const answers = await Promise.allSettled(ids.map((id) => status(id)));
  return ids.filter((_, i) => {
    const a = answers[i];
    return a.status === 'fulfilled' && !PROCESSING.includes(a.value.toLowerCase());
  });
}
