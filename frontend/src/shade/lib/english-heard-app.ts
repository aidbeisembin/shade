// Зависимости «Услышан английский» (english-heard.ts) в приложении: ядро, карточка в стопке, события.

import { invoke } from '@tauri-apps/api/core';
import { corner } from './corner';
import { modelSize } from './model-size';
import { checkSpeechModel, obtainSpeechModel } from './speech-model';
import { MODEL_NAME } from './speech-names';
import { subscribe } from './tauri-events';
import { ENGLISH_CARD_ID, isAutoRerecognizing, type EnglishCard, type EnglishDeps } from './english-heard';
import { startSummary, summaryToMarkdown } from './meeting';
import { titler } from './title-service';
import { summaryKindOf, type SummaryReply } from './summary-kind';
import { isTrashed, onTrashChange } from './meeting-trash';
import { shadeToast } from './toasts';
import { t, tf } from '@/shade/strings';

/** Как часто спрашивать ядро, кончилась ли запись. */
const IDLE_POLL_MS = 3000;

/** Событие окна: текст встречи заменён не окном «Распознать заново» (MeetingDetails перечитывает). */
export const TRANSCRIPT_REPLACED_EVENT = 'shade:transcript-replaced';

const log = (message: string, extra?: unknown) =>
  extra === undefined ? console.info('[shade] английский:', message) : console.info('[shade] английский:', message, extra);

function show(card: EnglishCard) {
  const name = MODEL_NAME['whisper-turbo'];
  switch (card.kind) {
    case 'ask':
      // Без срока: без ответа встреча останется без текста (или с текстом GigaAM). Закрыли - «Распознать заново» на странице встречи
      corner.show({
        id: ENGLISH_CARD_ID,
        timeout: null,
        view: {
          icon: 'info',
          title: t(card.reason === 'silent' ? 'enAskTitle' : 'enHeardDoneTitle'),
          hint: tf('enAskHint', { name, size: modelSize(card.mb) }),
          action: { label: t('modelDownload'), onClick: card.accept },
        },
      });
      return;
    case 'recognized':
      corner.show({ id: ENGLISH_CARD_ID, timeout: null, view: { icon: 'done', title: t('enForeignDoneTitle'), hint: tf('enForeignDoneHint', { name }) } });
      return;
    case 'nothing':
      corner.show({ id: ENGLISH_CARD_ID, timeout: null, view: { icon: 'info', title: t('enNothingTitle'), hint: t('enNothingHint') } });
      return;
    case 'working':
      corner.show({
        id: ENGLISH_CARD_ID,
        timeout: null,
        view: {
          icon: 'progress',
          title: t(card.silent ? 'enForeignWorkingTitle' : 'enHeardWorkingTitle'),
          hint: card.minutes
            ? tf('enHeardMinutes', { n: card.minutes })
            : t(card.step === 'download' ? 'enHeardDownloading' : card.step === 'wait' ? 'enHeardWaiting' : 'enHeardRerecognizing'),
          percent: card.percent,
          action: card.stop && { label: t('rerecStop'), onClick: card.stop },
          closable: false,
        },
      });
      return;
    case 'stopped':
      corner.show({ id: ENGLISH_CARD_ID, view: { icon: 'info', title: t('enStoppedTitle'), hint: t('enStoppedHint') } });
      return;
    case 'done':
      // Без срока: «Вернуть» нужно, пока человек не посмотрел текст. Снимается, когда текст встречи
      // заменили ещё раз или встреча ушла в корзину (english-heard.ts, watchStale)
      corner.show({
        id: ENGLISH_CARD_ID,
        timeout: null,
        view: { icon: 'done', title: t('enHeardDoneTitle'), hint: t('enHeardDoneHint'), action: { label: t('enHeardUndo'), onClick: card.revert } },
      });
      return;
    case 'failed':
      corner.show({
        id: ENGLISH_CARD_ID,
        timeout: null,
        view: {
          icon: 'problem',
          role: 'alert',
          title: t(card.silent ? 'enForeignFailedTitle' : 'enHeardFailedTitle'),
          hint: t(card.silent ? (card.reason === 'offline' ? 'enForeignOffline' : 'enForeignError') : card.reason === 'offline' ? 'enHeardOffline' : 'enHeardError'),
          action: { label: t('enHeardRetry'), onClick: card.retry },
        },
      });
      return;
    case 'reverted':
      corner.show({ id: ENGLISH_CARD_ID, view: { icon: 'done', title: t('enHeardRevertedTitle') } });
      return;
    case 'revert-failed':
      corner.show({
        id: ENGLISH_CARD_ID,
        timeout: null,
        view: { icon: 'problem', tone: 'error', role: 'alert', title: t('enHeardRevertFailedTitle'), hint: card.error, hintTitle: card.error },
      });
  }
}

function rerecognize(args: { meetingId: string; meetingFolderPath: string; language: string; model: string; provider: string }, onProgress: (percent: number) => void) {
  return new Promise<{ ok: true } | { ok: false; error: string }>((resolve) => {
    // Подписка до команды: событие не теряется, даже если ядро ответит сразу
    const offs: (() => void)[] = [];
    const finish = (r: { ok: true } | { ok: false; error: string }) => {
      offs.forEach((off) => off());
      resolve(r);
    };
    offs.push(
      subscribe<{ meeting_id?: string; progress_percentage?: number }>('retranscription-progress', (e) => {
        if (e.payload?.meeting_id === args.meetingId && typeof e.payload.progress_percentage === 'number') onProgress(e.payload.progress_percentage);
      }),
      subscribe<{ meeting_id?: string }>('retranscription-complete', (e) => {
        if (e.payload?.meeting_id === args.meetingId) finish({ ok: true });
      }),
      subscribe<{ meeting_id?: string; error?: string }>('retranscription-error', (e) => {
        if (e.payload?.meeting_id === args.meetingId) finish({ ok: false, error: e.payload?.error ?? 'error' });
      }),
    );
    log(`распознаю заново: ${args.provider}/${args.model}, язык ${args.language}`);
    invoke('start_retranscription_command', args).catch((error) => finish({ ok: false, error: String(error) }));
  });
}

/** Дождаться конца записи: ядро знает о ней точнее окна (команда is_recording). */
async function waitIdle(onWait: () => void) {
  let told = false;
  for (;;) {
    const recording = await invoke<boolean>('is_recording').catch(() => false);
    if (!recording) return;
    if (!told) {
      told = true;
      onWait();
    }
    await new Promise((r) => setTimeout(r, IDLE_POLL_MS));
  }
}

/** Снять «Вернуть», если текст встречи заменили ещё раз не этим переходом или встречу убрали в корзину. */
function watchStale(meetingId: string, onStale: (why: 'rerecognized' | 'trashed') => void) {
  let done = false;
  const offs: (() => void)[] = [];
  const fire = (why: 'rerecognized' | 'trashed') => {
    if (done) return;
    done = true;
    offs.forEach((off) => off());
    onStale(why);
  };
  offs.push(
    subscribe<{ meeting_id?: string }>('retranscription-complete', (e) => {
      if (e.payload?.meeting_id === meetingId && !isAutoRerecognizing(meetingId)) fire('rerecognized');
    }),
    onTrashChange(() => {
      if (isTrashed(meetingId)) fire('trashed');
    }),
  );
  return () => {
    done = true;
    offs.forEach((off) => off());
  };
}

async function rebuildSummary(meetingId: string) {
  await startSummary(meetingId);
  // Итоги пересобраны: название-дата получает название по сути вместе с ними; название по
  // содержанию или своё не перезаписывается (title-core.ts, тот же путь, что «Подвести итоги»)
  void titler.watchSummary(meetingId);
}

export const englishDeps: EnglishDeps = {
  ready: (spec) => checkSpeechModel(spec),
  obtain: (spec) => obtainSpeechModel(spec),
  waitIdle,
  rerecognize,
  cancel: async () => {
    await invoke('cancel_retranscription_command');
  },
  restore: async (meetingId, folder) => {
    await invoke('restore_previous_transcript_command', { meetingId, meetingFolderPath: folder });
  },
  summaryKind: async (meetingId) => summaryKindOf(await invoke<SummaryReply | null>('api_get_summary', { meetingId }), summaryToMarkdown),
  rebuildSummary,
  // То же предложение, что после ручного «Распознать заново» (RerecognizeDialog)
  offerSummary: (meetingId) =>
    shadeToast.success(t('rerecDone'), {
      description: t('rerecDoneSummary'),
      action: {
        label: t('rerecUpdateSummary'),
        onClick: () =>
          void rebuildSummary(meetingId)
            .then(() => englishDeps.replaced(meetingId))
            .catch((error) => log('итоги не запустились', error)),
      },
    }),
  watchStale,
  show,
  hide: () => corner.dismiss(ENGLISH_CARD_ID),
  replaced: (meetingId) => window.dispatchEvent(new CustomEvent(TRANSCRIPT_REPLACED_EVENT, { detail: { meetingId } })),
  log,
};

/**
 * Только в разработке: карточка без настоящей записи для снимков.
 * ?english=download|wait|rerec|done|offline|error|reverted|revert-failed|ask|recognized|nothing|stopped (язык: ?lang=…).
 */
export function previewEnglishCard(): boolean {
  if (process.env.NODE_ENV !== 'development' || typeof window === 'undefined') return false;
  const kind = new URLSearchParams(window.location.search).get('english');
  const noop = () => undefined;
  const card: EnglishCard | null =
    kind === 'download' || kind === 'wait' || kind === 'rerec'
      ? { kind: 'working', step: kind, ...(kind === 'rerec' && { percent: 42, minutes: 12, stop: () => setTimeout(() => show({ kind: 'stopped' }), 0) }) } // нажатие закрывает карточку, итог приходит после, как от ядра
      : kind === 'ask'
        ? { kind: 'ask', reason: 'silent', mb: 547, accept: noop }
        : kind === 'recognized' || kind === 'nothing' || kind === 'stopped'
        ? { kind }
        : kind === 'done'
        ? { kind: 'done', revert: () => show({ kind: 'reverted' }) }
        : kind === 'offline' || kind === 'error'
          ? { kind: 'failed', reason: kind, retry: noop }
          : kind === 'reverted'
            ? { kind: 'reverted' }
            : kind === 'revert-failed'
              ? { kind: 'revert-failed', error: 'no previous transcript' }
              : null;
  if (!card) return false;
  show(card);
  return true;
}
