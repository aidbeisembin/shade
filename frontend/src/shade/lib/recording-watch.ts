// Сторож записи со стороны интерфейса: что показать по событиям ядра (session_watch.rs,
// recording_commands.rs). Чистая логика без React и Tauri, проверяется тестом
// (recording-watch.test.ts); подписки и уведомления в use-recording-watch.ts.
//
// События ядра:
// - recording-idle-ask { silence_minutes, stop_in_minutes }: 10 минут без речи ни в микрофоне,
//   ни в звуке компьютера: вопрос «Запись ещё нужна?»;
// - recording-idle-cleared: речь вернулась или человек нажал «Продолжить»: вопрос снят;
// - recording-source-lost / recording-source-back { source }: источник перестал отдавать звук
//   и вернуть его не вышло; запись идёт на втором источнике;
// - recording-save-failing: кусок звука не записался на диск (нет места, сбой кодировщика);
// - recording-shutdown-progress { stage }: стадии остановки в ядре;
// - recording-auto-stopping / recording-auto-stopped { reason, silence_minutes }: ядро
//   остановило запись само, с сохранением записанного;
// - recording-error (строка): неустранимая ошибка потока, за ней идёт та же остановка.

import { t, tp } from '@/shade/strings';

export type AutoStopReason = 'silence' | 'no-audio' | 'never-started' | 'stream-error' | 'model-failed';
export type WatchSource = 'microphone' | 'system';
export type StopStage = 'transcribing' | 'saving';

export interface WatchState {
  /** Вопрос «Запись ещё нужна?»: сколько молчим и через сколько остановка. */
  ask: { silenceMinutes: number; stopInMinutes: number } | null;
  /** Источники, которые не пишутся. */
  lost: WatchSource[];
  /** Кусок звука не записался на диск (нет места, сбой кодировщика): текст идёт, звук под вопросом. */
  saveFailing: boolean;
  /** Ядро останавливает запись: стадия. null: остановка в ядре не идёт. */
  stopStage: StopStage | null;
  /** За эту остановку уже показывали «Сохраняю»: назад к «Дописываю реплики» не возвращаемся. */
  savingSeen: boolean;
}

export const WATCH_IDLE: WatchState = { ask: null, lost: [], saveFailing: false, stopStage: null, savingSeen: false };

export type WatchEvent =
  | { type: 'started' }
  | { type: 'idle-ask'; silenceMinutes: number; stopInMinutes: number }
  | { type: 'idle-cleared' }
  | { type: 'source-lost'; source: WatchSource }
  | { type: 'source-back'; source: WatchSource }
  | { type: 'save-failing' }
  /** Стадия остановки из ядра (recording-shutdown-progress) или начало автоостановки. */
  | { type: 'shutdown'; stage: string }
  /** Ядро закончило остановку (запись больше не идёт). */
  | { type: 'stopped' }
  /** Карточка после остановки ушла: следующая остановка начинает со «Дописываю реплики». */
  | { type: 'settled' };

/** Стадии ядра, на которых звук и текст уже собраны и идёт сохранение файла. */
const SAVING_STAGES = new Set(['finalizing', 'complete']);

export function reduceWatch(s: WatchState, e: WatchEvent): WatchState {
  switch (e.type) {
    case 'started':
      return WATCH_IDLE;
    case 'idle-ask':
      // Во время остановки вопрос уже не нужен
      return s.stopStage ? s : { ...s, ask: { silenceMinutes: e.silenceMinutes, stopInMinutes: e.stopInMinutes } };
    case 'idle-cleared':
      return s.ask ? { ...s, ask: null } : s;
    case 'source-lost':
      return s.lost.includes(e.source) ? s : { ...s, lost: [...s.lost, e.source] };
    case 'source-back':
      return s.lost.includes(e.source) ? { ...s, lost: s.lost.filter((x) => x !== e.source) } : s;
    case 'save-failing':
      return s.saveFailing || s.stopStage ? s : { ...s, saveFailing: true };
    case 'shutdown': {
      const saving = s.savingSeen || SAVING_STAGES.has(e.stage);
      return { ask: null, lost: [], saveFailing: false, stopStage: saving ? 'saving' : 'transcribing', savingSeen: saving };
    }
    case 'stopped':
      return { ...s, ask: null, lost: [], saveFailing: false, stopStage: null };
    case 'settled':
      return s.savingSeen || s.stopStage ? { ...s, stopStage: null, savingSeen: false } : s;
  }
}

/** Шаг карточки остановки: «Сохраняю» не сменяется обратно на «Дописываю реплики». */
export function shownStage<T extends string>(stage: T, watch: WatchState): T | 'saving' {
  return stage === 'transcribing' && watch.savingSeen ? 'saving' : stage;
}

export function parseSource(value: unknown): WatchSource | null {
  return value === 'microphone' || value === 'system' ? value : null;
}

const REASONS: AutoStopReason[] = ['silence', 'no-audio', 'never-started', 'stream-error', 'model-failed'];

/** Причина из события ядра; незнакомая считается ошибкой устройства (запись всё равно остановлена). */
export function parseReason(value: unknown): AutoStopReason {
  return REASONS.includes(value as AutoStopReason) ? (value as AutoStopReason) : 'stream-error';
}

/** Причина словами: «15 минут тишины», «Звук перестал поступать». */
export function autoStopReasonText(reason: AutoStopReason, silenceMinutes: number): string {
  switch (reason) {
    case 'silence':
      return tp('silenceMinutes', silenceMinutes);
    case 'no-audio':
      return t('autoStopNoAudio');
    case 'never-started':
      return t('autoStopNeverStarted');
    case 'model-failed':
      return t('autoStopModelFailed');
    default:
      return t('autoStopStreamError');
  }
}

/** Строка на странице встречи: «Остановлена сама: 15 минут тишины». */
export function autoStopLine(mark: AutoStopMark): string {
  const reason = autoStopReasonText(mark.reason, mark.minutes);
  return `${t('autoStopLine')}: ${reason.charAt(0).toLocaleLowerCase()}${reason.slice(1)}`;
}

/** Ядро не уложилось в предел старта (START_LIMIT, 30 с) или отказало по другой причине. */
export function startFailureKind(message: string | null | undefined): 'timeout' | 'other' {
  return /timed out/i.test(message ?? '') ? 'timeout' : 'other';
}

// Пометка «остановлена сама» для страницы встречи: свой ключ localStorage, запись
// опознаётся по папке записи (как в recording-marks.ts). Ключи и форматы ядра не затронуты.
export const AUTO_STOP_KEY = 'shade.autoStopped.v1';
const AUTO_STOP_KEEP = 300;

export interface AutoStopMark {
  reason: AutoStopReason;
  /** Минут тишины до остановки (для причины silence). */
  minutes: number;
  at: number;
}

type Store = Pick<Storage, 'getItem' | 'setItem'>;

function readMarks(store: Store): Record<string, AutoStopMark> {
  try {
    const value = JSON.parse(store.getItem(AUTO_STOP_KEY) ?? '{}') as unknown;
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, AutoStopMark>) : {};
  } catch {
    return {};
  }
}

export function rememberAutoStop(folder: string | null, mark: AutoStopMark, store: Store = localStorage): void {
  if (!folder) return;
  const all = { ...readMarks(store), [folder]: mark };
  // Старые пометки уходят: держим последние AUTO_STOP_KEEP
  const kept = Object.entries(all)
    .sort((a, b) => b[1].at - a[1].at)
    .slice(0, AUTO_STOP_KEEP);
  try {
    store.setItem(AUTO_STOP_KEY, JSON.stringify(Object.fromEntries(kept)));
  } catch {
    /* хранилище недоступно: страница встречи покажет запись без пометки */
  }
}

export function readAutoStop(folder: string | null | undefined, store?: Store): AutoStopMark | null {
  if (!folder) return null;
  const from = store ?? (typeof localStorage !== 'undefined' ? localStorage : null);
  if (!from) return null;
  const mark = readMarks(from)[folder];
  return mark && REASONS.includes(mark.reason) ? mark : null;
}

/**
 * Только в разработке: состояния сторожа без записи, чтобы смотреть и снимать карточки:
 * ?watch=starting | ask | save-failing | lost-mic | lost-system | start-failed | start-timeout | auto-stopped.
 */
export type WatchPreview = 'starting' | 'ask' | 'save-failing' | 'lost-mic' | 'lost-system' | 'start-failed' | 'start-timeout' | 'auto-stopped';
const PREVIEWS: WatchPreview[] = ['starting', 'ask', 'save-failing', 'lost-mic', 'lost-system', 'start-failed', 'start-timeout', 'auto-stopped'];

export function previewWatch(params: URLSearchParams | null): WatchPreview | null {
  if (process.env.NODE_ENV !== 'development' || !params) return null;
  return PREVIEWS.find((x) => x === params.get('watch')) ?? null;
}
