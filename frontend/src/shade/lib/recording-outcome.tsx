// Сигналы речи во время записи и решение после стопа.
//
// Ядро не сообщает уровень звука во время записи (start_audio_level_monitoring
// шлёт синтетические значения), поэтому опираемся на то, что есть:
// - transcription-progress: на каждый речевой сегмент после silero VAD;
// - transcript-update: распознанный текст с временем и уверенностью;
// - transcription-queue-complete: сколько речевых сегментов было за запись (при стопе);
// - transcription-error, transcript-error, transcription-warning: сбои распознавания.
//
// Провайдер один на приложение (app/layout.tsx), поэтому сигналы
// переживают переходы между страницами, а остановка из трея идёт тем же путём,
// что и кнопка.

'use client';

import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useRecordingState } from '@/contexts/RecordingStateContext';
import { useTranscripts } from '@/contexts/TranscriptContext';
import { useRecordingStop } from '@/hooks/useRecordingStop';
import { toSegment } from './meeting';
import { subscribe } from './tauri-events';
import { cleanSegments, isHallucination, judgeRecording, MIN_MEANINGFUL_WORDS, type NoTextReason, type RecordingVerdict, type SpeechSegment } from './speech';
import { assessContent } from './content-rules';
import { checkContent, folderMismatch, rememberDevCheck, type ContentCheck } from './content-check';
import { useSidebar } from '@/components/Sidebar/SidebarProvider';
import { hasTranscriptionModel } from './model-check';
import { invoke } from '@tauri-apps/api/core';
import { markDiscarded, markKept, purgeDiscarded } from './recording-marks';
import { purgeExpiredTrash, restoreMeeting, trashMeeting } from './meeting-trash';
import { shadeToast } from './toasts';
import { RESULT_ACTION_MS, RESULT_MS, outcomeTimeout } from './notice-timing';
import { corner } from './corner';
import { notifyRestored } from './corner-messages';
import { runCrashRecovery } from './crash-recovery';
import { nameAfterRecording, nameRecentMeetings, previewBackfillCard, runTitleBackfill, stillBusy } from './title-service';
import { runAfterMeeting, silentForeign, type EnglishTally } from './english-heard';
import { englishDeps } from './english-heard-app';
import { displayTitleBrief } from './format';
import { t } from '@/shade/strings';
import { useLang } from '@/shade/lib/lang';
import { noteMeetingCompleted, noteMeetingUncounted } from '@/shade/lib/feedback/store';

/** Идёт запись: проход по старым встречам ждёт её конца, проверяя раз в 5 с, не дольше 3 часов. */
const TITLE_WAIT_MS = 5000;
const TITLE_WAIT_TRIES = (3 * 60 * 60 * 1000) / TITLE_WAIT_MS;
/** Проход по старым встречам начинается через минуту после запуска: не мешает первому экрану и восстановлению после сбоя. */
const BACKFILL_DELAY_MS = 60_000;

/**
 * Сколько показывать итог отбракованной записи в доке (notice-timing.ts): без действия
 * («Пустая запись», «Речь не распознана») 4 с, с действием («Речи не было» и «Проверить звук»,
 * «Мало содержания» и «Вернуть») 6 с. Под указателем, в фокусе и с открытой «Проверить звук»
 * время не идёт, но не дольше NOTICE_MAX_MS, чтобы карточка не зависала.
 */
export const NOTICE_MS = RESULT_ACTION_MS;
export const NOTICE_MAX_MS = 30_000;
/** «Пустая запись» без действия: 4 с. */
export const EMPTY_NOTICE_MS = RESULT_MS;
/** Срок итога по причине: с действием дольше. */
export function noticeMs(verdict: DiscardVerdict): number {
  return outcomeTimeout(verdict);
}
/**
 * Детектор слышал речь, а слов пока меньше порога: ждём, пока ядро допишет последние
 * фразы (очередь распознавания пуста), не дольше этого, и только потом решаем.
 * Иначе короткая запись, чьи реплики ещё распознаются, ушла бы как «ничего не записалось».
 */
const LATE_TEXT_WAIT_MS = 20_000;
/** Как часто, кроме запуска, удалять насовсем то, что пролежало в корзине свой срок. */
const TRASH_PURGE_EVERY_MS = 6 * 60 * 60 * 1000;
/** Ключ sessionStorage: итог последней записи для страницы встречи (только Shade). */
export const OUTCOME_KEY = 'shade.recordingOutcome';

export interface LiveSpeech {
  /** Провайдер видел начало этой записи (после перезагрузки окна посреди записи нет). */
  tracking: boolean;
  /** Речевых сегментов по VAD. */
  vadSegments: number;
  /** Реплик с буквами, без галлюцинаций. */
  textSegments: number;
  /** Секунда записи (без пауз), когда последний раз была речь. */
  lastSpeechAt: number | null;
  recognitionFailed: boolean;
  /** Секунды записи, когда детектор или распознавание слышали речь (для «Пульса разговора»). */
  speechTimes: number[];
}

export interface StoredOutcome {
  folder: string | null;
  verdict: RecordingVerdict;
  vadSegments: number;
  recognitionFailed: boolean;
}

type StopHandler = (save: boolean) => Promise<void>;

/** Почему записи нет в списке: карточка у кнопки записи (FinishCard). */
export type DiscardVerdict =
  /** 0..2 значимых слова: не сохранена, тихо, 3 с. */
  | 'empty'
  /** Слов нет, детектор молчал, запись длинная: «Речи не было» и «Проверить звук». */
  | 'no-speech'
  /** Речь слышали, текста нет по явной причине (нет модели, сбой распознавания). */
  | 'unrecognized'
  /** Сохранена, но модель не нашла содержания: встреча в корзине, «Вернуть». */
  | 'low-content';

/** Запись не сохранена или убрана в корзину: короткая карточка у кнопки записи вместо тоста, с крестиком. */
export interface DiscardNotice {
  verdict: DiscardVerdict;
  /** low-content: встреча в корзине и её название (подпись карточки). */
  meetingId?: string | null;
  title?: string | null;
  /** low-content: «Вернуть» — встреча обратно в список. */
  undo?: () => Promise<void>;
  /** Причина задержать карточку: 'hover', 'focus', 'dialog'. */
  hold: (reason: string, on: boolean) => void;
  dismiss: () => void;
}

interface Ctx {
  live: LiveSpeech;
  /**
   * judging: идёт оценка (карточка у кнопки записи: «Дописываю реплики»);
   * discarding: речи нет, встреча не создаётся (карточка «запись не сохранена», строки нет).
   */
  finishing: 'judging' | 'discarding' | null;
  finish: (handleRecordingStop: StopHandler) => Promise<RecordingVerdict>;
  /**
   * Запись остановлена страховкой микрофона (с микрофона только нули): не сохраняется
   * и в корзину не идёт, без карточки итога (вместо неё карточка про микрофон).
   */
  abandon: (handleRecordingStop: StopHandler) => Promise<void>;
  notice: DiscardNotice | null;
}

const EMPTY: LiveSpeech = { tracking: false, vadSegments: 0, textSegments: 0, lastSpeechAt: null, recognitionFailed: false, speechTimes: [] };
const RecordingOutcomeContext = createContext<Ctx | null>(null);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const useIsoLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;
/** Сколько ждать id сохранённой встречи после «Остановить», мс. */
const SAVED_ID_WAIT_MS = 10_000;

async function notifyNotSaved() {
  try {
    await invoke('show_notification', {
      notification: {
        id: null,
        title: t('noSpeechNoticeTitle'),
        body: t('notSavedNotificationBody'),
        notification_type: 'RecordingStopped',
        priority: 'Normal',
        timeout: 'Default',
        icon: null,
        sound: false,
        actions: [],
      },
    });
  } catch (error) {
    console.info('[shade] Уведомление «Запись не сохранена» не показано:', error);
  }
}

export function readStoredOutcome(folder: string | null | undefined): StoredOutcome | null {
  try {
    const raw = sessionStorage.getItem(OUTCOME_KEY);
    const value = raw ? (JSON.parse(raw) as StoredOutcome) : null;
    return value && folder && value.folder === folder ? value : null;
  } catch {
    return null;
  }
}

export function ShadeRecordingProvider({ children }: { children: ReactNode }) {
  useLang();
  const recording = useRecordingState();
  const { transcriptsRef } = useTranscripts();
  const noop = useCallback(() => undefined, []);
  // Свой экземпляр оригинального хука: сохраняет встречу при остановке из трея и по «Вернуть»
  const { handleRecordingStop } = useRecordingStop(noop, noop);
  // id сохранённой встречи: useRecordingStop кладёт его в currentMeeting сайдбара
  const { currentMeeting, refetchMeetings } = useSidebar();
  const meetingRef = useRef(currentMeeting);
  meetingRef.current = currentMeeting;
  const refetchRef = useRef(refetchMeetings);
  refetchRef.current = refetchMeetings;
  const recordingNow = useRef(recording.isRecording);
  recordingNow.current = recording.isRecording;

  // id сохранённой встречи после «Остановить» (для «Услышан английский» и названия): ловится в том же
  // кадре, где встреча появилась. Полоса пикселей вместо названия идёт, только пока отвечает модель.
  /** Провайдер, на котором началась запись. */
  const engine = useRef<string | null>(null);
  const awaitingId = useRef<{ before: string | null; resolve: (id: string) => void } | null>(null);
  useIsoLayoutEffect(() => {
    const wait = awaitingId.current;
    const cur = currentMeeting?.id ?? null;
    if (!wait || !cur || cur === wait.before) return;
    awaitingId.current = null;
    wait.resolve(cur);
  }, [currentMeeting?.id]);

  const [live, setLive] = useState<LiveSpeech>(EMPTY);
  const [finishing, setFinishing] = useState<Ctx['finishing']>(null);
  const liveRef = useRef<LiveSpeech>(EMPTY);
  const segs = useRef<SpeechSegment[]>([]);
  /** Длины речевых сегментов без текста, если ядро когда-нибудь начнёт их присылать. */
  const vadDurations = useRef<number[]>([]);
  const queueTotal = useRef<number | null>(null);
  const seconds = useRef(0);
  const busy = useRef(false);
  const [notice, setNotice] = useState<DiscardNotice | null>(null);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Время показа карточки: остаток, момент запуска (null на паузе) и жёсткий срок. */
  const countdown = useRef<{ remaining: number; startedAt: number | null; hardStop: number } | null>(null);
  const holds = useRef(new Set<string>());
  const hardTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const closeNotice = useCallback(() => {
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
    if (hardTimer.current) clearTimeout(hardTimer.current);
    noticeTimer.current = null;
    hardTimer.current = null;
    countdown.current = null;
    holds.current.clear();
    setNotice(null);
  }, []);

  /** Запустить или остановить время показа по текущим причинам задержки. */
  const sync = useCallback(() => {
    const c = countdown.current;
    if (!c) return;
    const now = Date.now();
    const held = holds.current.size > 0;
    if (held && c.startedAt !== null) {
      c.remaining = Math.max(0, c.remaining - (now - c.startedAt));
      c.startedAt = null;
      if (noticeTimer.current) clearTimeout(noticeTimer.current);
      noticeTimer.current = null;
    } else if (!held && c.startedAt === null) {
      c.startedAt = now;
      noticeTimer.current = setTimeout(closeNotice, Math.min(c.remaining, Math.max(0, c.hardStop - now)));
    }
  }, [closeNotice]);

  const hold = useCallback(
    (reason: string, on: boolean) => {
      if (on === holds.current.has(reason)) return;
      if (on) holds.current.add(reason);
      else holds.current.delete(reason);
      sync();
    },
    [sync],
  );

  const showNotice = useCallback(
    (verdict: DiscardVerdict, extra: Pick<DiscardNotice, 'meetingId' | 'title' | 'undo'> = {}, persist = false) => {
      closeNotice();
      // Предпросмотр в разработке: карточка стоит, пока адрес тот же
      if (persist) {
        setNotice({ verdict, ...extra, hold, dismiss: closeNotice });
        return;
      }
      // Без действия 4 с, с действием 6 с; под указателем и в фокусе ждёт, не дольше NOTICE_MAX_MS
      const ms = noticeMs(verdict);
      const max = NOTICE_MAX_MS;
      countdown.current = { remaining: ms, startedAt: null, hardStop: Date.now() + max };
      hardTimer.current = setTimeout(closeNotice, max);
      setNotice({ verdict, ...extra, hold, dismiss: closeNotice });
      sync();
    },
    [closeNotice, hold, sync],
  );

  // Только в разработке: показать карточку без записи: ?finish=discarded («Пустая запись») или
  // ?notice=empty|no-speech|unrecognized|low-content. ?check=… задаёт исход проверки моделью
  // (content-check.ts). В сборке не работает
  useEffect(() => {
    if (process.env.NODE_ENV !== 'development') return;
    rememberDevCheck();
    const params = new URLSearchParams(window.location.search);
    const v = params.get('finish') === 'discarded' ? 'empty' : params.get('notice');
    if (v === 'empty' || v === 'no-speech' || v === 'unrecognized') showNotice(v, {}, true);
    if (v === 'low-content') showNotice(v, { meetingId: 'preview', title: 'Meeting 14_11_26_10_02_00', undo: async () => undefined }, true);
  }, [showNotice]);

  /**
   * Слой 2: встреча с 3..15 значимыми словами уже сохранена и стоит в списке; модель итогов
   * отвечает, есть ли в ней содержание. «Нет» — встреча в корзину и карточка «Мало содержания»
   * с «Вернуть». Модель недоступна или молчит 20 с — встреча остаётся. Интерфейс не ждёт.
   */
  const reviewSaved = useCallback(
    async (pending: Promise<ContentCheck>, before: string | null, folder: string | null) => {
      let id: string | null = null;
      for (let i = 0; i < 100 && !id; i++) {
        const cur = meetingRef.current?.id ?? null;
        if (cur && cur !== before) id = cur;
        else await sleep(100);
      }
      const check = await pending;
      console.info(`[shade] Проверка моделью: ${check.result} (${check.detail}), встреча ${id ?? 'не найдена'}`);
      if (check.result !== 'empty' || !id) return;
      // Та ли встреча: папка записи совпадает (человек мог открыть другую встречу)
      const meta = await invoke<{ title?: string; folder_path?: string | null } | null>('api_get_meeting_metadata', { meetingId: id }).catch(() => null);
      if (!meta) {
        console.info('[shade] Проверка моделью: сохранённая встреча не опознана, оставляю в списке');
        return;
      }
      const mismatch = folderMismatch(folder, meta.folder_path);
      if (mismatch) {
        console.info(`[shade] Проверка моделью: ${mismatch}, оставляю встречу в списке`);
        return;
      }
      try {
        await trashMeeting(id);
      } catch (error) {
        console.warn('[shade] Проверка моделью: встречу не удалось перенести в корзину, оставляю:', error);
        return;
      }
      // Убрана в корзину: для «Как вам Shade?» это не завершённая встреча; «Вернуть» возвращает в счёт
      noteMeetingUncounted(id);
      const meetingId = id;
      const title = meta.title ?? null;
      const undo = async () => {
        try {
          await restoreMeeting(meetingId);
          noteMeetingCompleted(meetingId);
          notifyRestored({ id: meetingId, title });
        } catch (error) {
          shadeToast.error(t('restoreFailed'), { description: String(error) });
        }
      };
      // Идёт новая запись: док занят ею, итог прошлой записи уходит в правый нижний угол
      if (recordingNow.current) {
        corner.show({
          view: { icon: 'info', title: t('lowContentTitle'), hint: title ? `${t('lowContentHint')} · ${displayTitleBrief(title)}` : t('lowContentHint'), action: { label: t('undoDelete'), onClick: () => void undo() } },
        });
        return;
      }
      showNotice('low-content', { meetingId, title, undo });
    },
    [showNotice],
  );

  /**
   * «Услышан английский» (english-heard.ts): встреча на GigaAM сохранена, а определитель ядра
   * услышал английский. Счёт берётся сразу после сохранения (новая запись его обнуляет), переход
   * ждёт конца новой записи: Whisper Turbo не делит процессор с живым распознаванием.
   */
  const englishSaved = useCallback(async (savedId: Promise<string | null>, folder: string | null, review: Promise<void> | null, silent: boolean) => {
    const id = await savedId;
    if (!id) return;
    const tally = await invoke<EnglishTally>('lang_guard_english_heard').catch(() => null);
    if (!tally?.heard && !silent) return;
    if (review) await review.catch(() => undefined);
    const meta = await invoke<{ folder_path?: string | null } | null>('api_get_meeting_metadata', { meetingId: id }).catch(() => null);
    if (!meta?.folder_path || folderMismatch(folder, meta.folder_path)) return;
    // Новая запись не мешает докачке модели; перераспознавание само ждёт её конца (english-heard.ts, waitIdle)
    await runAfterMeeting(id, meta.folder_path, tally, englishDeps, silent);
  }, []);

  const waitIdle = useCallback(async () => !(await stillBusy(() => recordingNow.current, TITLE_WAIT_TRIES, TITLE_WAIT_MS, sleep)), []);

  /**
   * Название по расшифровке (владелец 29.12.2026): последним, когда текст встречи уже окончательный
   * (английский распознан заново) и проверка моделью её не убрала. Две модели разом не работают.
   */
  const nameSaved = useCallback(
    async (savedId: Promise<string | null>, before: Array<Promise<void> | null>) => {
      await Promise.allSettled(before);
      const id = await savedId;
      if (id) await nameAfterRecording(id, waitIdle);
    },
    [waitIdle],
  );

  // При запуске: удалить из базы пустые записи, которые не успели удалить в прошлый
  // раз, и очистить корзину от встреч старше TRASH_TTL_DAYS (30 дней, discard-policy.ts)
  useEffect(() => {
    void purgeDiscarded();
    void purgeExpiredTrash();
    // Прерванные сбоем записи: ядро создаёт встречи, здесь тихое уведомление и перечитанный список
    void runCrashRecovery((ids) => {
      void refetchRef.current?.();
    });
    // Разработка: карточка прохода без модели (?titles=renamed|reverted|revert-failed)
    previewBackfillCard();
    // Один проход по старым встречам с названием-датой и готовыми итогами (title-backfill.ts):
    // после старта, в фоне, только локальной моделью; идёт запись - ждёт её конца
    const backfill = setTimeout(
      () => void runTitleBackfill(waitIdle).then(() => nameRecentMeetings(waitIdle)),
      BACKFILL_DELAY_MS,
    );
    // Приложение живёт в трее неделями: срок корзины проверяется и раз в 6 часов
    const id = setInterval(() => void purgeExpiredTrash(), TRASH_PURGE_EVERY_MS);
    return () => {
      clearInterval(id);
      clearTimeout(backfill);
    };
  }, [waitIdle]);

  seconds.current = recording.activeDuration ?? seconds.current;

  const update = useCallback((patch: Partial<LiveSpeech>) => {
    liveRef.current = { ...liveRef.current, ...patch };
    setLive(liveRef.current);
  }, []);

  const finish = useCallback(
    async (handle: StopHandler): Promise<RecordingVerdict> => {
      if (busy.current) return 'speech';
      busy.current = true;
      setFinishing('judging');
      try {
        // В ядре очередь закрывается до recording-stopped; при остановке из трея событие уже пришло
        for (let i = 0; i < 30 && queueTotal.current === null && liveRef.current.tracking; i++) await sleep(100);
        const collect = (): SpeechSegment[] => {
          const own = segs.current;
          const fromContext: SpeechSegment[] = transcriptsRef.current.map((t) => ({
            text: (t.text ?? '').trim(),
            duration: typeof t.duration === 'number' ? t.duration : null,
          }));
          return own.length >= fromContext.length ? own : fromContext;
        };
        const vadSegments = () => Math.max(liveRef.current.vadSegments, queueTotal.current ?? 0);
        // Детектор слышал речь, а слов меньше порога: последние фразы могут ещё распознаваться
        // (у короткой записи это почти весь текст). Ждём пустую очередь, потом решаем
        let waited = 0;
        const meaningful = () => assessContent(collect().map((x) => x.text)).count;
        if (vadSegments() > 0 && meaningful() < MIN_MEANINGFUL_WORDS) {
          const t0 = Date.now();
          while (Date.now() - t0 < LATE_TEXT_WAIT_MS && meaningful() < MIN_MEANINGFUL_WORDS) {
            try {
              const st = await invoke<{ is_processing?: boolean; chunks_in_queue?: number }>('get_transcription_status');
              if (!st?.is_processing && !st?.chunks_in_queue) break;
            } catch {
              break;
            }
            await sleep(300);
          }
          // Событие с текстом последнего чанка приходит чуть позже, чем очередь пустеет
          await sleep(600);
          waited = Date.now() - t0;
        }
        const segments = collect();
        const vad = vadSegments();
        // Секунды речи по детектору (для журнала): длины речевых сегментов, о которых ядро сообщило
        const known = [...segments.map((x) => x.duration), ...vadDurations.current].filter(
          (d): d is number => typeof d === 'number' && Number.isFinite(d),
        );
        const detectorSeconds = known.length ? known.reduce((a, b) => a + b, 0) : null;
        const model = await hasTranscriptionModel();
        const noTextReason: NoTextReason | null =
          model === false ? 'no-model' : liveRef.current.recognitionFailed ? 'recognition-error' : null;

        const judgement = judgeRecording({
          segments,
          vadSegments: vad,
          detectorSeconds,
          noTextReason,
          durationSec: liveRef.current.tracking ? seconds.current : null,
        });
        let verdict = judgement.verdict;
        let reason = judgement.reason;
        const folder = sessionStorage.getItem('last_recording_folder_path');
        const name = sessionStorage.getItem('last_recording_meeting_name');

        // Начало записи не видели (окно перезагрузили посреди записи): не выбрасываем,
        // сохраняем как есть обычной встречей
        if (verdict !== 'speech' && !liveRef.current.tracking) {
          verdict = 'speech';
          // i18n-ignore: журнал разработчика, не интерфейс
          reason = 'начало записи не отслежено, сохраняем как есть';
        }

        // Речь была, слов нет, распознавала GigaAM: человек говорил не на русском. Не выбрасываем,
        // сохраняем и распознаём Whisper Turbo (english-heard.ts)
        const silent =
          verdict === 'empty' &&
          silentForeign({ provider: engine.current ?? (await invoke<{ provider?: string } | null>('api_get_transcript_config').catch(() => null))?.provider ?? null, speechSeconds: detectorSeconds, chunks: vad, failed: noTextReason !== null });
        if (silent) {
          markKept(folder);
          verdict = 'speech';
          // i18n-ignore: журнал разработчика, не интерфейс
          reason = 'речь была, GigaAM не дала текста: сохраняем и распознаём заново';
        }

        // Журнал решения: одна строка на каждую остановку (консоль окна; логгер
        // приложения tauri-plugin-log в ядре не подключён, из интерфейса недоступен)
        // i18n-ignore: журнал разработчика, не интерфейс
        const fmt = (n: number | null) => (n === null ? 'нет данных' : `${n.toFixed(1)} с`);
        console.info(
          `[shade] Итог записи: длительность ${fmt(seconds.current)}, речь по детектору ${fmt(detectorSeconds)} ` +
            `(${vad} сегм.), реплик ${judgement.segmentsBefore} → ${judgement.segmentsAfter} после чистки, ` +
            `слов ${judgement.words}, значимых ${judgement.meaningful}, ожидание последних фраз ${waited} мс, ` +
            `модель ${model === null ? 'не проверена' : model ? 'есть' : 'нет'}, ` +
            `ошибка распознавания ${liveRef.current.recognitionFailed ? 'да' : 'нет'} → ${verdict}: ${reason}`,
        );

        try {
          sessionStorage.setItem(
            OUTCOME_KEY,
            JSON.stringify({ folder, verdict, vadSegments: vad, recognitionFailed: liveRef.current.recognitionFailed } satisfies StoredOutcome),
          );
        } catch {
          /* страница встречи покажет общую причину */
        }

        if (verdict === 'speech') {
          // 3..15 значимых слов: вопрос модели идёт параллельно с сохранением, встреча в списке как обычно
          const check =
            judgement.tier === 'check' && liveRef.current.tracking
              ? checkContent(cleanSegments(segments).map((x) => x.text).join(' '))
              : null;
          const before = meetingRef.current?.id ?? null;
          // id сохранённой встречи ловит эффект выше (тот же кадр, что и сама встреча); нет за 10 с: без названия
          const savedId = new Promise<string | null>((resolve) => {
            awaitingId.current = { before, resolve };
            setTimeout(() => {
              if (awaitingId.current?.resolve !== resolve) return;
              awaitingId.current = null;
              resolve(null);
            }, SAVED_ID_WAIT_MS);
          });
          setFinishing(null);
          await handle(true);
          const review = check ? reviewSaved(check, before, folder) : null;
          const english = englishSaved(savedId, folder, review, silent);
          void nameSaved(savedId, [review, english]);
          return verdict;
        }

        // Значимых слов 0..2: встреча не создаётся. Строка обработки в списке гаснет
        // (finishing 'discarding' → фаза null), карточка у кнопки записи та же, с итогом по
        // контексту: «Пустая запись - не сохранена» (уходит сама через 3 с); слов нет, детектор
        // молчал, запись длинная — «Речи не было» с «Проверить звук»; речь слышали, текста нет
        // по явной причине — «Речь не распознана». Файл звука остаётся в
        // папке записей, как у оригинала при «не сохранять». Пометка «не сохранять» ставится до любой записи в базу, поэтому
        // такая встреча не появится в списке и не откроется по адресу. В базу не пишем
        // (оригинальный путь handleRecordingStop(false)); то, что успело попасть в базу
        // с этой папкой, удаляется. В корзину ничего не уходит: корзина только для
        // удалённого человеком; файл звука остаётся в папке записей, как у оригинала.
        markDiscarded(folder, name, 0);
        setFinishing('discarding');
        showNotice(verdict);
        await handle(false);
        void purgeDiscarded();
        // Окно за другим приложением: системное уведомление, иначе карточку никто не увидит.
        // Через менеджер уведомлений ядра: он учитывает согласие, «Не беспокоить» и
        // настройку «Уведомлять об остановке записи»
        if (verdict === 'no-speech' && typeof document !== 'undefined' && (document.visibilityState === 'hidden' || !document.hasFocus())) {
          void notifyNotSaved();
        }
        return verdict;
      } finally {
        busy.current = false;
        setFinishing(null);
      }
    },
    [transcriptsRef, showNotice, reviewSaved, englishSaved, nameSaved],
  );

  const abandon = useCallback(async (handle: StopHandler) => {
    if (busy.current) return;
    busy.current = true;
    setFinishing('discarding');
    try {
      // Папку записи ядро сообщает событием recording-stopped (useRecordingStop)
      for (let i = 0; i < 30 && !sessionStorage.getItem('last_recording_folder_path'); i++) await sleep(100);
      const folder = sessionStorage.getItem('last_recording_folder_path');
      const name = sessionStorage.getItem('last_recording_meeting_name');
      markDiscarded(folder, name, 0);
      await handle(false);
      void purgeDiscarded();
      console.info(`[shade] Итог записи: с микрофона только нули, не сохраняем (без корзины), папка ${folder ?? 'неизвестна'}`);
    } finally {
      busy.current = false;
      setFinishing(null);
    }
  }, []);

  // Обработчики из ref: подписки живут всё время работы провайдера и не
  // переподписываются, когда меняются finish и handleRecordingStop.
  const stopRef = useRef({ finish, handleRecordingStop });
  stopRef.current = { finish, handleRecordingStop };

  useEffect(() => {
    const offs = [
      subscribe('recording-started', () => {
        // Новая запись: карточка о прошлой закрывается
        closeNotice();
        segs.current = [];
        vadDurations.current = [];
        queueTotal.current = null;
        seconds.current = 0;
        liveRef.current = { ...EMPTY, tracking: true };
        // Модель этой записи: сменили в настройках посреди записи - работает со следующей встречи
        engine.current = null;
        void invoke<{ provider?: string } | null>('api_get_transcript_config')
          .then((c) => (engine.current = c?.provider ?? null))
          .catch(() => undefined);
        setLive(liveRef.current);
      }),
      subscribe<{ chunks_queued?: number; duration?: number }>('transcription-progress', (e) => {
        const queued = Number(e.payload?.chunks_queued ?? 0);
        if (typeof e.payload?.duration === 'number') vadDurations.current = [...vadDurations.current, e.payload.duration];
        update({
          vadSegments: Math.max(liveRef.current.vadSegments, queued),
          lastSpeechAt: seconds.current,
          speechTimes: [...liveRef.current.speechTimes.slice(-2000), seconds.current],
        });
      }),
      subscribe<{ text?: string; duration?: number }>('transcript-update', (e) => {
        // Для подсчёта слов исходный текст: ядро не подписывает спикеров, а эвристика
        // toSegment приняла бы «Давайте договоримся: …» за имя спикера
        const raw = (e.payload?.text ?? '').trim();
        const text = toSegment({ text: raw } as never).text;
        const duration = typeof e.payload?.duration === 'number' ? e.payload.duration : null;
        segs.current = [...segs.current, { text: raw, duration }];
        if (/\p{L}/u.test(text) && !isHallucination(text)) {
          update({
            textSegments: liveRef.current.textSegments + 1,
            lastSpeechAt: seconds.current,
            speechTimes: [...liveRef.current.speechTimes.slice(-2000), seconds.current],
          });
        }
      }),
      subscribe<{ total_chunks?: number }>('transcription-queue-complete', (e) => {
        queueTotal.current = Number(e.payload?.total_chunks ?? 0);
      }),
      subscribe<{ phase?: string }>('transcription-error', (e) => {
        if (e.payload?.phase !== 'startup') update({ recognitionFailed: true });
      }),
      subscribe('transcript-error', () => update({ recognitionFailed: true })),
      subscribe('transcription-warning', () => update({ recognitionFailed: true })),
      // Остановка из трея: tray.rs шлёт recording-stop-complete после stop_recording
      subscribe<boolean>('recording-stop-complete', (e) => {
        const { finish: fin, handleRecordingStop: stop } = stopRef.current;
        if (e.payload === false) void stop(false);
        else void fin(stop);
      }),
    ];
    return () => offs.forEach((off) => off());
  }, [update, closeNotice]);

  const value = useMemo(
    () => ({ live, finishing, finish, abandon, notice }),
    [live, finishing, finish, abandon, notice],
  );
  return <RecordingOutcomeContext.Provider value={value}>{children}</RecordingOutcomeContext.Provider>;
}

export function useRecordingOutcome(): Ctx {
  const ctx = useContext(RecordingOutcomeContext);
  if (!ctx) throw new Error('useRecordingOutcome outside ShadeRecordingProvider');
  return ctx;
}
