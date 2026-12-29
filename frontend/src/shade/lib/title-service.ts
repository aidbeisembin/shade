// Название встречи: настоящие зависимости (ядро Tauri, корзина, язык интерфейса) для createTitler
// из title-core.ts и точки входа для экранов: titler, onTitleSet, onTitlePending,
// markTitleManual, runTitleBackfill. Правила и тесты: title-core.ts, meeting-title.ts, title-backfill.ts.

import { invoke } from '@tauri-apps/api/core';
import { cleanSegments, isShownText } from './speech';
import { summaryToMarkdown, toSegment } from './meeting';
import { classifySummaryError } from './summary-error';
import { reportSummaryFailure } from './summary-report';
import { pickDuration, recordedSeconds } from './recording-duration';
import { isTrashed } from './meeting-trash';
import { getLang } from './lang';
import { createTitler, type SetResult, type TitleDeps } from './title-core';
import { createPendingStore } from './title-reveal';
import { track } from './stats';
import { corner } from './corner';
import { BACKFILL_CARD_ID, BACKFILL_KEY, parseBackfillState, runBackfill, type BackfillCard, type BackfillDeps } from './title-backfill';
import { nameRecent, RECENT_KEY } from './title-recent';
import { t, tp } from '@/shade/strings';

export type { ModelInfo, SkipReason, TitleLog, TitleMode, TitleOutcome } from './title-core';
export { createTitler, stillBusy } from './title-core';

// --- настоящие зависимости ------------------------------------------------------

const TITLE_EVENT = 'shade-title-set';

export function onTitleSet(fn: (id: string, title: string) => void): () => void {
  if (typeof window === 'undefined') return () => undefined;
  const handler = (e: Event) => {
    const d = (e as CustomEvent<{ id: string; title: string }>).detail;
    if (d) fn(d.id, d.title);
  };
  window.addEventListener(TITLE_EVENT, handler);
  return () => window.removeEventListener(TITLE_EVENT, handler);
}

const PENDING_EVENT = 'shade-title-pending';
/** Встречи, чьё название сейчас придумывается: строка, появившаяся позже, тоже узнает. */
const pending = createPendingStore((id, on) => {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(PENDING_EVENT, { detail: { id, on } }));
});

/** Название встречи id придумывается: вместо названия и даты полоса пикселей (список и шапка встречи). */
export function isTitlePending(id: string): boolean {
  return pending.has(id);
}

/**
 * Взять (true) или отпустить (false) ожидание названия. Держат путь после «Остановить»
 * (recording-outcome.tsx) и запрос к модели (progress в title-core.ts); каждый отпускает своё.
 * Только сигнал для экрана, в данные не пишется.
 */
export function setTitlePending(id: string, on: boolean): void {
  pending.set(id, on);
}

export function onTitlePending(fn: (id: string, on: boolean) => void): () => void {
  if (typeof window === 'undefined') return () => undefined;
  const handler = (e: Event) => {
    const d = (e as CustomEvent<{ id: string; on: boolean }>).detail;
    if (d) fn(d.id, d.on);
  };
  window.addEventListener(PENDING_EVENT, handler);
  return () => window.removeEventListener(PENDING_EVENT, handler);
}

interface TranscriptRow {
  text?: string;
}

const realDeps: TitleDeps = {
  async model() {
    const cfg = await invoke<{ provider?: string | null; model?: string | null; ollamaEndpoint?: string | null } | null>('api_get_model_config');
    const configured = Boolean(cfg?.provider && cfg?.model);
    // privacy.ts тянет подписки на события Tauri: подключаем в момент вызова, а не при загрузке модуля
    const { summaryPrivacy } = await import('./privacy');
    const p = summaryPrivacy(cfg?.provider, cfg?.ollamaEndpoint);
    return { configured, level: configured ? p.level : 'unknown', provider: p.provider };
  },
  async load(id) {
    const [meta, page, summary] = await Promise.all([
      invoke<{ title?: string } | null>('api_get_meeting_metadata', { meetingId: id }),
      invoke<{ transcripts?: TranscriptRow[] }>('api_get_meeting_transcripts', { meetingId: id, limit: 5000, offset: 0 }),
      // Итоги не прочитались: как будто их нет, название остаётся датой
      invoke<{ status?: string; data?: unknown } | null>('api_get_summary', { meetingId: id }).catch(() => null),
    ]);
    if (!meta) return null;
    const list = page?.transcripts ?? [];
    const texts = cleanSegments(list.map((x) => ({ text: toSegment(x as never).text })).filter((s) => isShownText(s.text))).map((s) => s.text);
    const ready = (summary?.status ?? '').toLowerCase() === 'completed';
    return { id, title: meta.title ?? '', texts, summary: ready ? summaryToMarkdown(summary?.data) : null };
  },
  async origin(id) {
    return (await invoke<'manual' | 'auto' | null>('api_get_title_origin', { meetingId: id })) ?? null;
  },
  generate: (system, user, allowCloud) => invoke<string>('api_generate_title_text', { systemPrompt: system, userPrompt: user, allowCloud }),
  async setAuto(id, expected, title) {
    return invoke<SetResult>('api_set_auto_title', { meetingId: id, expectedTitle: expected, newTitle: title });
  },
  async summaryStatus(id) {
    const res = await invoke<{ status?: string } | null>('api_get_summary', { meetingId: id });
    return res?.status ?? '';
  },
  trashed: (id) => isTrashed(id),
  uiLang: () => getLang(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  log(entry) {
    // Журнал разработчика (консоль окна): без текста встречи и без самого названия
    if (entry.event === 'skip') console.info(`[shade] Название встречи ${entry.id}: остаётся прежним (${entry.reason}${entry.detail ? `: ${entry.detail}` : ''})`);
    else console.info(`[shade] Название встречи ${entry.id}: записано (${entry.mode}, ${entry.lang})`);
  },
  announce(id, title) {
    if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(TITLE_EVENT, { detail: { id, title } }));
  },
  progress: setTitlePending,
  summaryReady: () => track('app_summary_ready'),
  async summaryFailed(id) {
    // Класс по сырой строке ядра; наружу уходит только класс (summary-report.ts)
    const [res, config] = await Promise.all([
      invoke<{ error?: string | null } | null>('api_get_summary', { meetingId: id }).catch(() => null),
      invoke<{ provider?: string } | null>('api_get_model_config').catch(() => null),
    ]);
    reportSummaryFailure(classifySummaryError(res?.error, { provider: config?.provider ?? null }));
  },
};

export const titler = createTitler(realDeps);

/** Человек переименовал встречу: пометка «моё название» до записи названия, дальше автоматика встречу не трогает. */
export async function markTitleManual(meetingId: string): Promise<void> {
  try {
    await invoke('api_mark_title_manual', { meetingId });
  } catch (error) {
    // Пометка не записалась: название всё равно сохраняется; от перезаписи его бережёт и проверка «ожидаемое → новое»
    console.warn('[shade] Пометка «название задал человек» не записана:', error);
  }
}

// --- проход по старым встречам (title-backfill.ts) ---------------------------------

/** Карточка прохода в стопке: без срока, пока человек не увидел «Вернуть». */
export function showBackfillCard(card: BackfillCard): void {
  switch (card.kind) {
    case 'renamed':
      corner.show({
        id: BACKFILL_CARD_ID,
        timeout: null,
        view: { icon: 'done', title: t('titlesRenamedTitle'), hint: tp('titlesRenamedHint', card.count), action: { label: t('titlesUndo'), onClick: card.revert } },
      });
      return;
    case 'reverted':
      corner.show({ id: BACKFILL_CARD_ID, view: { icon: 'done', title: t('titlesRevertedTitle'), hint: t('titlesRevertedHint') } });
      return;
    case 'revert-failed':
      corner.show({ id: BACKFILL_CARD_ID, timeout: null, view: { icon: 'problem', tone: 'error', role: 'alert', title: t('titlesRevertFailedTitle'), hint: card.error, hintTitle: card.error } });
  }
}

function backfillDeps(waitIdle: () => Promise<boolean>): BackfillDeps {
  return {
    read: () => parseBackfillState(typeof localStorage === 'undefined' ? null : localStorage.getItem(BACKFILL_KEY)),
    write(state) {
      try {
        localStorage.setItem(BACKFILL_KEY, JSON.stringify(state));
      } catch (error) {
        console.warn('[shade] titles backfill: state not saved', error);
      }
    },
    model: realDeps.model,
    list: () => invoke<Array<{ id: string; title: string }>>('api_get_meetings').then((l) => l ?? []),
    trashed: (id) => isTrashed(id),
    waitIdle,
    titleOne: (id) => titler.titleOne(id, { mode: 'backfill' }),
    async restore(r) {
      const result = await invoke<SetResult>('api_set_auto_title', { meetingId: r.id, expectedTitle: r.to, newTitle: r.from });
      if (result !== 'set') return result;
      // Человек выбрал дату: дальше автоматика встречу не трогает (и «Обновить итоги» тоже)
      await markTitleManual(r.id);
      realDeps.announce(r.id, r.from);
      return result;
    },
    show: showBackfillCard,
    log: (message) => console.info(`[shade] titles backfill: ${message}`),
  };
}

let backfillStarted = false;

/** Один раз за запуск, в фоне (recording-outcome.tsx). Проход один на установку: отметка в BACKFILL_KEY. */
export async function runTitleBackfill(waitIdle: () => Promise<boolean>): Promise<void> {
  if (backfillStarted) return;
  backfillStarted = true;
  const result = await runBackfill(backfillDeps(waitIdle)).catch((e) => `error: ${String(e)}`);
  console.info(`[shade] titles backfill: ${result}`);
}

/** Запись сохранена: название по расшифровке, локальной моделью. Идёт новая запись - ждём её конца. */
export async function nameAfterRecording(id: string, waitIdle: () => Promise<boolean>): Promise<void> {
  if (await waitIdle()) await titler.titleOne(id, { mode: 'after-recording' });
}

/** При запуске, после прохода по старым: недавние встречи, которые не успели получить название (title-recent.ts). */
export async function nameRecentMeetings(waitIdle: () => Promise<boolean>): Promise<void> {
  const named = await nameRecent({
    asked() {
      try {
        const v = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]');
        return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [];
      } catch {
        return [];
      }
    },
    remember(ids) {
      try {
        localStorage.setItem(RECENT_KEY, JSON.stringify(ids));
      } catch (error) {
        console.warn('[shade] recent titles: state not saved', error);
      }
    },
    list: () => invoke<Array<{ id: string; title: string }>>('api_get_meetings').then((l) => l ?? []),
    trashed: (id) => isTrashed(id),
    waitIdle,
    titleOne: (id) => titler.titleOne(id, { mode: 'after-recording' }),
    now: () => Date.now(),
  }).catch((e) => `error: ${String(e)}`);
  console.info(`[shade] recent titles: ${named}`);
}

/** Только в разработке: карточка прохода без модели (?titles=renamed|reverted|revert-failed). */
export function previewBackfillCard(): boolean {
  if (process.env.NODE_ENV !== 'development' || typeof window === 'undefined') return false;
  const kind = new URLSearchParams(window.location.search).get('titles');
  if (kind === 'renamed') showBackfillCard({ kind, count: 7, revert: () => showBackfillCard({ kind: 'reverted', count: 7 }) });
  else if (kind === 'reverted') showBackfillCard({ kind, count: 7 });
  else if (kind === 'revert-failed') showBackfillCard({ kind, error: 'database is locked' });
  else return false;
  return true;
}
