// «Услышан английский» (решение владельца 30.11.2026, docs/ui/notifications.md): встреча записана на
// GigaAM, а определитель ядра (whisper_engine/lang_guard.rs, маленькая Whisper tiny) услышал в ней
// английскую речь выше порога. После остановки Shade сама докачивает Whisper Turbo и распознаёт
// заново только эту встречу в режиме ru-en. Движок не меняется (решение штаба 30.11.2026): язык встреч
// сам не меняется, следующие встречи пишет GigaAM, определитель слушает каждую. Одна
// встреча с английским не должна делать все следующие русские встречи медленнее.
//
// Перераспознавание не идёт во время записи: после докачки ждём её конца (deps.waitIdle), ядро само
// тоже откажет (retranscription.rs, retranscription_refusal). «Повторить» идёт тем же путём.
//
// Итоги (правило владельца): собраны ядром и не правлены - пересобираются сами после перехода и после
// «Вернуть»; правлены или не понять - предложение «Обновить итоги», как после ручного «Распознать заново».
//
// «Вернуть»: прежний текст из файла previous (команда ядра restore_previous_transcript_command,
// переживает перезапуск). Он верен, пока текст встречи не заменили ещё раз: карточка снимается, когда
// встречу распознали заново не этим переходом, и когда встреча ушла в корзину (удаление в Shade идёт
// только через корзину). Правки реплик в Shade нет, поэтому правка текста карточку не снимает.
// Карточка одна, id `english-heard`: ход, итог и ошибка заменяют друг друга на месте.
//
// Запись вообще без текста (владелец 28.12.2026, английское видео): на чужом языке GigaAM не отдаёт ни
// слова. Раньше такая запись считалась пустой и пропадала. Теперь: речь была, слов нет, распознавала
// GigaAM (silentForeign) - встреча сохраняется и идёт тем же путём (reason 'silent'). С 30.12.2026
// определитель слушает и куски без текста, но его модели может ещё не быть, поэтому правило осталось.
//
// Whisper Turbo не скачана: сначала вопрос с размером, загрузка только по нажатию (владелец 28.12.2026).
//
// Зависимости внедряются: поток проверяется тестом без ядра (english-heard.test.ts).

import { GIGAAM_PROVIDER, modelOf, targetOf, variantOf, WHISPER_PROVIDER, type SpeechModelSpec, type SpeechVariant } from '@/shade/lib/speech-variant';
import type { CurrentSpeech } from '@/shade/lib/speech-switch';
import { TimeLeft } from '@/shade/lib/time-left';
import type { SummaryKind } from '@/shade/lib/summary-kind';

export type { SummaryKind };

/** Счёт определителя за запись (команда ядра `lang_guard_english_heard`). */
export interface EnglishTally {
  en_seconds: number;
  ru_seconds: number;
  unsure_seconds: number;
  en_chunks: number;
  judged_chunks: number;
  /** Из `en_seconds` уже записано английскими словами: это делает TinyASR прямо во время записи. */
  written_seconds?: number;
  /** Определитель работал: модель tiny была и загрузилась. */
  guard_ready: boolean;
  /** Порог ядра пройден (EN_MIN_SECONDS, EN_MIN_CHUNKS, EN_MIN_SHARE). */
  heard: boolean;
}

/** Модель определителя: качается в фоне, пока выбран вариант «Русский» (GigaAM). Имя как `GUARD_MODEL` в ядре. */
export const GUARD_SPEC: SpeechModelSpec = { engine: 'whisper', provider: WHISPER_PROVIDER, model: 'tiny', mb: 75 };

export const ENGLISH_CARD_ID = 'english-heard';

/**
 * Доля английского в речи, с которой встреча распознаётся заново сама (владелец 29.12.2026: русская
 * встреча на 56 минут ушла на перераспознавание). Порог ядра, 3 %, подобран на чистых записях; в живой
 * встрече столько набирается из названий, терминов и шума. Меньше пятой части - встреча русская:
 * ничего не делаем, «Распознать заново» есть на её странице. Проверен замером 30.12.2026
 * (docs/case/metrics.md): на русском подкасте ложная доля 0,3 %, настоящая показана точно.
 */
export const AUTO_MIN_SHARE = 0.2;

export function englishShare(t: Pick<EnglishTally, 'en_seconds' | 'ru_seconds'>): number {
  const decided = t.en_seconds + t.ru_seconds;
  return decided > 0 ? t.en_seconds / decided : 0;
}

/**
 * Доля английского, который остался без английских слов. Записанное TinyASR заново не нужно: на
 * смешанной речи она вместе с GigaAM ошибается в 16,4 % слов, Whisper Turbo в 15,6 %
 * (docs/case/metrics.md), а перераспознавание занимает минуты.
 */
export function missedShare(t: Pick<EnglishTally, 'en_seconds' | 'ru_seconds' | 'written_seconds'>): number {
  const decided = t.en_seconds + t.ru_seconds;
  return decided > 0 ? Math.max(0, t.en_seconds - (t.written_seconds ?? 0)) / decided : 0;
}

/**
 * Переходить ли. Только встреча на GigaAM (вариант «Русский») с работавшим определителем и порогом.
 * Другой выбор человека (English, «Русский и английский», ручной движок) не трогаем: там
 * определитель не работает или английский уже распознаётся.
 */
export function shouldSwitch(tally: EnglishTally | null | undefined, variant: SpeechVariant | null): boolean {
  if (!tally || !tally.guard_ready || !tally.heard) return false;
  if (missedShare(tally) < AUTO_MIN_SHARE) return false;
  return variant === 'ru';
}

/** Столько секунд речи без единого слова на GigaAM: это не шум, а другой язык. */
export const SILENT_MIN_SECONDS = 8;
/** Длительность речи ядро не сообщило: столько речевых кусков. */
export const SILENT_MIN_CHUNKS = 3;

/** Запись без текста, хотя речь была: GigaAM не поняла язык. Решает, сохранять ли её вместо «Пустая запись». */
export function silentForeign(e: { provider: string | null; speechSeconds: number | null; chunks: number; failed: boolean }): boolean {
  if (e.provider !== GIGAAM_PROVIDER || e.failed || e.chunks === 0) return false;
  return e.speechSeconds === null ? e.chunks >= SILENT_MIN_CHUNKS : e.speechSeconds >= SILENT_MIN_SECONDS;
}

/** Почему распознаём заново: `heard` - определитель услышал английский, `silent` - у GigaAM нет текста. */
export type EnglishReason = 'heard' | 'silent';

export type EnglishCard =
  /** Модели нет: спросить до загрузки. */
  | { kind: 'ask'; reason: EnglishReason; mb: number; accept: () => void }
  | { kind: 'working'; step: 'download' | 'wait' | 'rerec'; silent?: boolean; percent?: number; minutes?: number | null; stop?: () => void }
  /** Человек остановил: прежний текст на месте. */
  | { kind: 'stopped' }
  | { kind: 'done'; revert: () => void }
  /** `silent`: прежнего текста не было, возвращать нечего. */
  | { kind: 'recognized' }
  /** `silent`: и Whisper Turbo слов не нашла. */
  | { kind: 'nothing' }
  | { kind: 'failed'; reason: 'offline' | 'error'; silent?: boolean; retry: () => void }
  | { kind: 'reverted' }
  | { kind: 'revert-failed'; error: string };


export interface EnglishEnv {
  /** Текущий движок и язык: переход только с варианта «Русский». Движок переход не меняет. */
  current(): CurrentSpeech;
}

export interface EnglishDeps {
  /** Модель уже скачана. */
  ready(spec: SpeechModelSpec): Promise<boolean>;
  /** Скачать модель и дождаться: false - нет сети или сбой загрузки. */
  obtain(spec: SpeechModelSpec): Promise<boolean>;
  /** Дождаться конца записи. `onWait` вызывается один раз, если запись идёт и ждать придётся. */
  waitIdle(onWait: () => void): Promise<void>;
  /** Распознать встречу заново и дождаться события ядра по ней. */
  rerecognize(args: { meetingId: string; meetingFolderPath: string; language: string; model: string; provider: string }, onProgress: (percent: number) => void): Promise<{ ok: true } | { ok: false; error: string }>;
  /** Остановить распознавание: ядро закончит кусок и ответит ошибкой, текст встречи не изменится. */
  cancel(): Promise<void>;
  restore(meetingId: string, folder: string): Promise<void>;
  /** Итоги встречи: нет, собраны ядром и не правлены, правлены (или не понять). */
  summaryKind(meetingId: string): Promise<SummaryKind>;
  /** Пересобрать итоги (ядро держит прежние до готовых новых). */
  rebuildSummary(meetingId: string): Promise<void>;
  /** Предложить «Обновить итоги» (как после ручного «Распознать заново»). */
  offerSummary(meetingId: string): void;
  /**
   * Следить, не стал ли «Вернуть» неверным: текст встречи заменён ещё раз не этим переходом
   * (`rerecognized`) или встреча в корзине (`trashed`). Возвращает отписку.
   */
  watchStale(meetingId: string, onStale: (why: 'rerecognized' | 'trashed') => void): () => void;
  show(card: EnglishCard): void;
  /** Убрать карточку (её «Вернуть» больше неверен). */
  hide(): void;
  /** Текст встречи заменён не окном «Распознать заново»: страница встречи перечитывает его. */
  replaced(meetingId: string): void;
  log(message: string, extra?: unknown): void;
}

export type EnglishOutcome = 'skip' | 'asked' | 'done' | 'nothing' | 'stopped' | 'offline' | 'error';

/** Журнал разработчика через внедрённую зависимость (имя `log`: проверка i18n его не считает интерфейсом). */
const log = (deps: EnglishDeps, message: string, extra?: unknown) => deps.log(message, extra);

/** Встречи, которые сейчас распознаются заново автоматически: окно «Распознать заново» молчит о них. */
const auto = new Set<string>();
export const isAutoRerecognizing = (meetingId: string) => auto.has(meetingId);

/** Слежка за карточкой «Вернуть»: одна, как сама карточка. Новый переход снимает прежнюю. */
let stopWatch: (() => void) | null = null;
function unwatch() {
  stopWatch?.();
  stopWatch = null;
}

/**
 * После сохранения встречи: проверить счёт и, если нужно, перейти. `silent`: речь была, текста нет
 * (silentForeign, решено по модели, на которой шла запись), счёт определителя тут пуст.
 */
export async function afterMeeting(meetingId: string, folder: string, tally: EnglishTally | null, env: EnglishEnv, deps: EnglishDeps, silent = false): Promise<EnglishOutcome> {
  const now = env.current();
  if (silent) {
    log(deps, 'речь была, GigaAM не дала текста');
    return start(meetingId, folder, 'silent', env, deps);
  }
  if (tally?.guard_ready) {
    log(deps, `английского ${tally.en_seconds.toFixed(0)} с в ${tally.en_chunks} кусках из ${tally.judged_chunks}, ${(englishShare(tally) * 100).toFixed(0)} % речи, порог ${AUTO_MIN_SHARE * 100} %`);
  }
  if (!shouldSwitch(tally, variantOf(now.provider, now.model, now.language))) return 'skip';
  return start(meetingId, folder, 'heard', env, deps);
}

/** Модель скачана - распознаём сразу; нет - карточка с размером, дальше по нажатию. */
async function start(meetingId: string, folder: string, reason: EnglishReason, env: EnglishEnv, deps: EnglishDeps): Promise<EnglishOutcome> {
  const spec = modelOf('ru-en', env.current().model);
  if (await deps.ready(spec)) return switchToRuEn(meetingId, folder, env, deps, reason);
  unwatch();
  log(deps, `${spec.model} не скачана, спрашиваю`);
  deps.show({ kind: 'ask', reason, mb: spec.mb, accept: () => void switchToRuEn(meetingId, folder, env, deps, reason) });
  return 'asked';
}

/** Итоги после замены текста: собраны ядром - пересобрать; правлены - предложить; нет - ничего. */
async function refreshSummary(meetingId: string, deps: EnglishDeps): Promise<void> {
  const kind = await deps.summaryKind(meetingId).catch((error) => {
    log(deps, 'итоги не прочитались, предлагаю обновить', error);
    return 'keep' as const;
  });
  if (kind === 'none') return;
  if (kind === 'keep') {
    deps.offerSummary(meetingId);
    return;
  }
  try {
    await deps.rebuildSummary(meetingId);
    log(deps, 'итоги пересобираются по новому тексту');
  } catch (error) {
    // Ядро держит прежние итоги, человек может обновить сам
    log(deps, 'итоги не пересобрались, предлагаю обновить', error);
    deps.offerSummary(meetingId);
  }
}

/** Распознать встречу заново в ru-en (движок не меняется). Повтор: та же функция. */
export async function switchToRuEn(meetingId: string, folder: string, env: EnglishEnv, deps: EnglishDeps, reason: EnglishReason = 'heard'): Promise<EnglishOutcome> {
  unwatch();
  const before = env.current();
  const target = targetOf('ru-en', before.language, before.model);
  const retry = () => void switchToRuEn(meetingId, folder, env, deps, reason);
  const silent = reason === 'silent' ? { silent: true } : {};

  deps.show({ kind: 'working', step: 'download', ...silent });
  if (!(await deps.obtain(modelOf('ru-en', before.model)))) {
    log(deps, 'Whisper Turbo не скачалась, текст GigaAM остаётся');
    deps.show({ kind: 'failed', reason: 'offline', ...silent, retry });
    return 'offline';
  }

  // Во время записи не распознаём: Turbo рядом с живым распознаванием отнимет у записи процессор
  await deps.waitIdle(() => {
    log(deps, 'идёт запись, распознаю после остановки');
    deps.show({ kind: 'working', step: 'wait', ...silent });
  });

  let stopped = false;
  const stop = () => {
    stopped = true;
    log(deps, 'остановлено человеком');
    void deps.cancel().catch((error) => log(deps, 'остановка не удалась', error));
  };
  const left = new TimeLeft();
  deps.show({ kind: 'working', step: 'rerec', ...silent, stop });
  auto.add(meetingId);
  let result: { ok: true } | { ok: false; error: string };
  try {
    result = await deps.rerecognize({ meetingId, meetingFolderPath: folder, language: target.language, model: target.model, provider: target.provider }, (percent) => {
      const minutes = left.push(percent);
      // Нажали «Остановить»: ядро дочитывает кусок, карточку не возвращаем
      if (!stopped) deps.show({ kind: 'working', step: 'rerec', ...silent, percent, minutes, stop });
    });
  } catch (error) {
    result = { ok: false, error: String(error) };
  } finally {
    auto.delete(meetingId);
  }
  if (!result.ok && stopped) {
    deps.show({ kind: 'stopped' });
    return 'stopped';
  }
  // Слов нет - для ядра это ошибка, прежний текст (пустой) остался
  if (!result.ok && reason === 'silent' && /No text recognized|No speech detected/.test(result.error)) {
    deps.show({ kind: 'nothing' });
    return 'nothing';
  }
  if (!result.ok) {
    log(deps, 'перераспознавание не удалось, текст GigaAM остаётся', result.error);
    deps.show({ kind: 'failed', reason: 'error', ...silent, retry });
    return 'error';
  }

  await refreshSummary(meetingId, deps);
  deps.replaced(meetingId);
  if (reason === 'silent') {
    // Прежнего текста не было: «Вернуть» нечего
    deps.show({ kind: 'recognized' });
    return 'done';
  }
  let stale = false;
  const unsubscribe = deps.watchStale(meetingId, (why) => {
    stale = true;
    log(deps, `«Вернуть» снят: ${why === 'trashed' ? 'встреча в корзине' : 'текст распознан заново'}`);
    unwatch();
    deps.hide();
  });
  stopWatch = unsubscribe;
  deps.show({
    kind: 'done',
    revert: () => {
      // Карточку уже сняли, а нажатие успело: прежний текст неверен, не возвращаем
      if (stale) return;
      unwatch();
      void revert(meetingId, folder, deps);
    },
  });
  return 'done';
}

/** «Вернуть»: прежний текст, итоги по нему. Движок не трогаем: переход его не менял. */
export async function revert(meetingId: string, folder: string, deps: EnglishDeps): Promise<boolean> {
  try {
    await deps.restore(meetingId, folder);
  } catch (error) {
    log(deps, 'текст не вернулся', error);
    deps.show({ kind: 'revert-failed', error: String(error) });
    return false;
  }
  await refreshSummary(meetingId, deps);
  deps.replaced(meetingId);
  deps.show({ kind: 'reverted' });
  return true;
}

// ─── Связь с приложением ───

let env: EnglishEnv | null = null;
/** SpeechKeeper даёт доступ к настройкам распознавания, пока смонтирован. */
export function setEnglishEnv(next: EnglishEnv | null) {
  env = next;
}

let queue: Promise<unknown> = Promise.resolve();

/** Из итога записи: встречи по очереди, по одной. Нет SpeechKeeper: пропуск (в журнал). */
export function runAfterMeeting(meetingId: string, folder: string, tally: EnglishTally | null, deps: EnglishDeps, silent = false) {
  queue = queue
    .then(() => {
      if (!env) {
        log(deps, 'настройки распознавания недоступны, английский не проверен');
        return 'skip';
      }
      return afterMeeting(meetingId, folder, tally, env, deps, silent);
    })
    .catch((error) => log(deps, 'перераспознавание после «Услышан английский» прервано', error));
  return queue;
}

/** Только для тестов. */
export function resetEnglishForTest() {
  env = null;
  queue = Promise.resolve();
  auto.clear();
  unwatch();
}
