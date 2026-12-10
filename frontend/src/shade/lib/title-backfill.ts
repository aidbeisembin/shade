// Один проход по старым встречам (задача 10.12.2026): у встречи название-дата, которое дала запись
// («Meeting ДД_ММ_ГГ_ЧЧ_ММ_СС»), и готовые итоги - она получает название по сути, как новая
// встреча после итогов. Потом одна карточка «Встречи переименованы» с «Вернуть».
// Чистая часть без Tauri и без экрана (тесты title-backfill.test.ts); настоящие зависимости
// и запуск в title-service.ts (runTitleBackfill).
//
// Правила:
// - Только локальная модель итогов: человек ничего не нажимал, облаку ничего не уходит само
//   (решение 16.11.2026). Облачная, «неизвестная» или ненастроенная модель: проход не идёт и не
//   отмечается сделанным, попытка при следующем запуске.
// - Только название, которое дала запись (строгий образец, isAutoTitle): «Встреча 10 дек» или своё,
//   набранное руками, не трогаем. Ручное (пометка manual в title.json) отсеивает titleOne.
// - По одной, в фоне; идёт запись - ждём её конца (модель и распознавание делят процессор).
// - Ход пишется после каждой переименованной встречи: закрыли Shade посреди прохода - при следующем
//   запуске проход продолжается, и «Вернуть» вернёт все, включая прежние.
// - «Вернуть»: каждой встрече прежнее название, если его с тех пор не меняли (ядро сверяет
//   ожидаемое), и пометка manual: человек выбрал дату, дальше автоматика встречу не трогает.

import type { ModelInfo, SetResult, TitleOutcome } from './title-core';

/** Новый ключ localStorage (задача 10.12.2026, docs/case/decisions.md): ход и итог прохода. */
export const BACKFILL_KEY = 'shade.titles.backfill';
export const BACKFILL_CARD_ID = 'titles-backfill';

/** Название, которое дала запись (useRecordingStart): только его проход меняет. */
const RECORDING_TITLE = /^Meeting \d{2}_\d{2}_\d{2}_\d{2}_\d{2}_\d{2}$/;

export interface Renamed {
  id: string;
  from: string;
  to: string;
}

export interface BackfillState {
  v: 1;
  done: boolean;
  renamed: Renamed[];
}

export type BackfillCard =
  | { kind: 'renamed'; count: number; revert: () => void }
  | { kind: 'reverted'; count: number }
  | { kind: 'revert-failed'; error: string };

export type BackfillResult = 'already' | 'no-model' | 'cloud' | 'busy' | 'list-failed' | 'done';

export interface BackfillDeps {
  read(): BackfillState | null;
  write(state: BackfillState): void;
  model(): Promise<ModelInfo>;
  list(): Promise<Array<{ id: string; title: string }>>;
  trashed(id: string): boolean;
  /** Ждёт конца записи; false - запись так и не кончилась, проход откладывается до следующего запуска. */
  waitIdle(): Promise<boolean>;
  titleOne(id: string): Promise<TitleOutcome>;
  /** Прежнее название обратно (ядро сверяет ожидаемое) и пометка manual; announce для списка. */
  restore(r: Renamed): Promise<SetResult>;
  show(card: BackfillCard): void;
  log(message: string): void;
}

export function parseBackfillState(raw: string | null): BackfillState | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<BackfillState>;
    if (v?.v !== 1 || typeof v.done !== 'boolean' || !Array.isArray(v.renamed)) return null;
    const renamed = v.renamed.filter((r): r is Renamed => !!r && typeof r.id === 'string' && typeof r.from === 'string' && typeof r.to === 'string');
    return { v: 1, done: v.done, renamed };
  } catch {
    return null;
  }
}

export function isRecordingTitle(title: string | null | undefined): boolean {
  return RECORDING_TITLE.test((title ?? '').trim());
}

/** «Вернуть»: по одной; изменённые с тех пор человеком пропускаются молча (его правка главнее). */
export async function revertBackfill(deps: BackfillDeps, renamed: Renamed[]): Promise<void> {
  let count = 0;
  let error: string | null = null;
  const left: Renamed[] = [];
  for (const r of renamed) {
    const result = await deps.restore(r).catch((e) => `error:${String(e)}` as const);
    if (result === 'set') count++;
    else if (typeof result === 'string' && result.startsWith('error:')) {
      error = result.slice(6, 166);
      left.push(r);
    } else deps.log(`undo ${r.id}: skipped (${result})`);
  }
  deps.write({ v: 1, done: true, renamed: left });
  if (error) deps.show({ kind: 'revert-failed', error });
  else deps.show({ kind: 'reverted', count });
}

export async function runBackfill(deps: BackfillDeps): Promise<BackfillResult> {
  const state = deps.read() ?? { v: 1 as const, done: false, renamed: [] };
  if (state.done) return 'already';

  const model = await deps.model().catch(() => null);
  if (!model?.configured) return 'no-model';
  if (model.level !== 'local') return 'cloud';

  const list = await deps.list().catch(() => null);
  if (!list) return 'list-failed';
  const candidates = list.filter((m) => isRecordingTitle(m.title) && !deps.trashed(m.id));
  const renamed = [...state.renamed];

  for (const m of candidates) {
    if (!(await deps.waitIdle())) {
      deps.log('recording in progress, pass postponed to the next launch');
      return 'busy';
    }
    const out = await deps.titleOne(m.id).catch(() => null);
    if (out?.status === 'set') {
      renamed.push({ id: m.id, from: m.title, to: out.title });
      deps.write({ v: 1, done: false, renamed });
    }
  }

  deps.write({ v: 1, done: true, renamed });
  deps.log(`pass finished: ${renamed.length} of ${candidates.length + state.renamed.length} renamed`);
  if (renamed.length > 0) deps.show({ kind: 'renamed', count: renamed.length, revert: () => void revertBackfill(deps, renamed) });
  return 'done';
}
