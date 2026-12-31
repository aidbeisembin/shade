// Название без итогов у недавних встреч (владелец 29.12.2026): после «Остановить» встречу называет
// локальная модель, а здесь добор при запуске - для тех, кому не успели: закрыли ноутбук, вышли из
// Shade, модель ещё качалась. Чистая часть без Tauri; зависимости и запуск в title-service.ts.
//
// - Только название, которое дала запись, и только встречи за RECENT_DAYS: старые списком не трогаем.
// - Только локальная модель: облаку текст сам не уходит (решение 16.11.2026).
// - Каждой встрече одна попытка: ответ не подошёл или текста мало - она больше не спрашивается.
//   Не дошло до модели (не настроена, сбой, занято) - попробуем при следующем запуске.

import type { TitleOutcome } from './title-core';
import { isRecordingTitle } from './title-backfill';

/** Новый ключ localStorage: id встреч, которых уже спрашивали. */
export const RECENT_KEY = 'shade.titles.asked';
export const RECENT_DAYS = 7;
const KEEP_IDS = 200;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Когда началась запись, по её названию «Meeting ДД_ММ_ГГ_ЧЧ_ММ_СС»; не оно - `null`. */
export function recordedAt(title: string): number | null {
  if (!isRecordingTitle(title)) return null;
  const [d, mo, y, h, mi, s] = title.trim().slice('Meeting '.length).split('_').map(Number);
  return new Date(2000 + y, mo - 1, d, h, mi, s).getTime();
}

/** Вторая попытка ничего не изменит. */
export function settled(out: TitleOutcome): boolean {
  return out.status === 'set' || ['bad-answer', 'little-text', 'manual', 'not-default'].includes(out.reason);
}

export interface RecentDeps {
  asked(): string[];
  remember(ids: string[]): void;
  list(): Promise<Array<{ id: string; title: string }>>;
  trashed(id: string): boolean;
  /** Ждёт конца записи; false - так и не кончилась. */
  waitIdle(): Promise<boolean>;
  titleOne(id: string): Promise<TitleOutcome>;
  now(): number;
}

export async function nameRecent(deps: RecentDeps): Promise<number> {
  const asked = deps.asked();
  const since = deps.now() - RECENT_DAYS * DAY_MS;
  const list = (await deps.list()).filter((m) => (recordedAt(m.title) ?? 0) >= since && !asked.includes(m.id) && !deps.trashed(m.id));
  let named = 0;
  for (const m of list) {
    if (!(await deps.waitIdle())) break;
    const out = await deps.titleOne(m.id);
    // Модели нет или она облачная: остальным ответ тот же
    if (out.status === 'skipped' && (out.reason === 'no-model' || out.reason === 'cloud-not-allowed')) break;
    if (out.status === 'set') named++;
    if (settled(out)) {
      asked.push(m.id);
      deps.remember(asked.slice(-KEEP_IDS));
    }
  }
  return named;
}
