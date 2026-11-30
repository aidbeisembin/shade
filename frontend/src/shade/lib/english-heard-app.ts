// Зависимости «Услышан английский» (english-heard.ts) в приложении: ядро, карточка в углу, события.

import { invoke } from '@tauri-apps/api/core';
import { corner } from './corner';
import { obtainSpeechModel } from './speech-model';
import { subscribe } from './tauri-events';
import { ENGLISH_CARD_ID, type EnglishCard, type EnglishDeps } from './english-heard';
import { t } from '@/shade/strings';

/** Событие окна: текст встречи заменён не окном «Распознать заново» (MeetingDetails перечитывает). */
export const TRANSCRIPT_REPLACED_EVENT = 'shade:transcript-replaced';

const log = (message: string, extra?: unknown) =>
  extra === undefined ? console.info('[shade] английский:', message) : console.info('[shade] английский:', message, extra);

function show(card: EnglishCard) {
  switch (card.kind) {
    case 'working':
      corner.show({
        id: ENGLISH_CARD_ID,
        timeout: null,
        view: { icon: 'progress', title: t('enHeardWorkingTitle'), hint: t(card.step === 'download' ? 'enHeardDownloading' : 'enHeardRerecognizing'), closable: false },
      });
      return;
    case 'done':
      // Без срока: «Вернуть» нужно, пока человек не посмотрел текст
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
          title: t('enHeardFailedTitle'),
          hint: t(card.reason === 'offline' ? 'enHeardOffline' : 'enHeardError'),
          action: { label: t('enHeardRetry'), onClick: card.retry },
        },
      });
      return;
    case 'reverted':
      corner.show({ id: ENGLISH_CARD_ID, view: { icon: 'done', title: t('enHeardRevertedTitle'), hint: t('enHeardRevertedHint') } });
      return;
    case 'revert-failed':
      corner.show({
        id: ENGLISH_CARD_ID,
        timeout: null,
        view: { icon: 'problem', tone: 'error', role: 'alert', title: t('enHeardRevertFailedTitle'), hint: card.error, hintTitle: card.error },
      });
  }
}

function rerecognize(args: { meetingId: string; meetingFolderPath: string; language: string; model: string; provider: string }) {
  return new Promise<{ ok: true } | { ok: false; error: string }>((resolve) => {
    // Подписка до команды: событие не теряется, даже если ядро ответит сразу
    const offs: (() => void)[] = [];
    const finish = (r: { ok: true } | { ok: false; error: string }) => {
      offs.forEach((off) => off());
      resolve(r);
    };
    offs.push(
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

export const englishDeps: EnglishDeps = {
  obtain: (spec) => obtainSpeechModel(spec),
  rerecognize,
  restore: async (meetingId, folder) => {
    await invoke('restore_previous_transcript_command', { meetingId, meetingFolderPath: folder });
  },
  show,
  replaced: (meetingId) => window.dispatchEvent(new CustomEvent(TRANSCRIPT_REPLACED_EVENT, { detail: { meetingId } })),
  log,
};

/**
 * Только в разработке: карточка без настоящей записи для снимков.
 * ?english=download|rerec|done|offline|error|reverted|revert-failed (язык: ?lang=…).
 */
export function previewEnglishCard(): boolean {
  if (process.env.NODE_ENV !== 'development' || typeof window === 'undefined') return false;
  const kind = new URLSearchParams(window.location.search).get('english');
  const noop = () => undefined;
  const card: EnglishCard | null =
    kind === 'download' || kind === 'rerec'
      ? { kind: 'working', step: kind }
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
