// «Услышан английский» (решение владельца 30.11.2026, docs/ui/notifications.md): встреча записана на
// GigaAM, а определитель ядра (whisper_engine/lang_guard.rs, маленькая Whisper tiny) услышал в ней
// английскую речь выше порога. После остановки Shade сама докачивает Whisper Turbo и распознаёт
// заново только эту встречу в режиме ru-en. Движок не меняется (решение штаба 30.11.2026): отметка
// «English» сама не ставится, следующие встречи пишет GigaAM, определитель слушает каждую. Одна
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
// Зависимости внедряются: поток проверяется тестом без ядра (english-heard.test.ts).

import { modelOf, targetOf, variantOf, WHISPER_PROVIDER, type SpeechModelSpec, type SpeechVariant } from '@/shade/lib/speech-variant';
import type { CurrentSpeech } from '@/shade/lib/speech-switch';
import type { SummaryKind } from '@/shade/lib/summary-kind';

export type { SummaryKind };

/** Счёт определителя за запись (команда ядра `lang_guard_english_heard`). */
export interface EnglishTally {
  en_seconds: number;
  ru_seconds: number;
  unsure_seconds: number;
  en_chunks: number;
  judged_chunks: number;
  /** Определитель работал: модель tiny была и загрузилась. */
  guard_ready: boolean;
  /** Порог ядра пройден (EN_MIN_SECONDS, EN_MIN_CHUNKS, EN_MIN_SHARE). */
  heard: boolean;
}

/** Модель определителя: качается в фоне, пока выбран вариант «Русский» (GigaAM). Имя как `GUARD_MODEL` в ядре. */
export const GUARD_SPEC: SpeechModelSpec = { engine: 'whisper', provider: WHISPER_PROVIDER, model: 'tiny', mb: 75 };

export const ENGLISH_CARD_ID = 'english-heard';

/**
 * Переходить ли. Только встреча на GigaAM (вариант «Русский») с работавшим определителем и порогом.
 * Другой выбор человека (English, «Русский и английский», ручной движок) не трогаем: там
 * определитель не работает или английский уже распознаётся.
 */
export function shouldSwitch(tally: EnglishTally | null | undefined, variant: SpeechVariant | null): boolean {
  if (!tally || !tally.guard_ready || !tally.heard) return false;
  return variant === 'ru';
}

export type EnglishCard =
  | { kind: 'working'; step: 'download' | 'wait' | 'rerec' }
  | { kind: 'done'; revert: () => void }
  | { kind: 'failed'; reason: 'offline' | 'error'; retry: () => void }
  | { kind: 'reverted' }
  | { kind: 'revert-failed'; error: string };


export interface EnglishEnv {
  /** Текущий движок и язык: переход только с варианта «Русский». Движок переход не меняет. */
  current(): CurrentSpeech;
}

export interface EnglishDeps {
  /** Скачать модель и дождаться: false - нет сети или сбой загрузки. */
  obtain(spec: SpeechModelSpec): Promise<boolean>;
  /** Дождаться конца записи. `onWait` вызывается один раз, если запись идёт и ждать придётся. */
  waitIdle(onWait: () => void): Promise<void>;
  /** Распознать встречу заново и дождаться события ядра по ней. */
  rerecognize(args: { meetingId: string; meetingFolderPath: string; language: string; model: string; provider: string }): Promise<{ ok: true } | { ok: false; error: string }>;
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

export type EnglishOutcome = 'skip' | 'done' | 'offline' | 'error';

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

/** После сохранения встречи: проверить счёт и, если нужно, перейти. */
export async function afterMeeting(meetingId: string, folder: string, tally: EnglishTally | null, env: EnglishEnv, deps: EnglishDeps): Promise<EnglishOutcome> {
  const now = env.current();
  if (!shouldSwitch(tally, variantOf(now.provider, now.model, now.language))) return 'skip';
  log(deps, `английский услышан: ${tally?.en_seconds.toFixed(0)} с в ${tally?.en_chunks} кусках из ${tally?.judged_chunks}`);
  return switchToRuEn(meetingId, folder, env, deps);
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
export async function switchToRuEn(meetingId: string, folder: string, env: EnglishEnv, deps: EnglishDeps): Promise<EnglishOutcome> {
  unwatch();
  const before = env.current();
  const target = targetOf('ru-en', before.language, before.model);
  const retry = () => void switchToRuEn(meetingId, folder, env, deps);

  deps.show({ kind: 'working', step: 'download' });
  if (!(await deps.obtain(modelOf('ru-en', before.model)))) {
    log(deps, 'Whisper Turbo не скачалась, текст GigaAM остаётся');
    deps.show({ kind: 'failed', reason: 'offline', retry });
    return 'offline';
  }

  // Во время записи не распознаём: Turbo рядом с живым распознаванием отнимет у записи процессор
  await deps.waitIdle(() => {
    log(deps, 'идёт запись, распознаю после остановки');
    deps.show({ kind: 'working', step: 'wait' });
  });

  deps.show({ kind: 'working', step: 'rerec' });
  auto.add(meetingId);
  let result: { ok: true } | { ok: false; error: string };
  try {
    result = await deps.rerecognize({ meetingId, meetingFolderPath: folder, language: target.language, model: target.model, provider: target.provider });
  } catch (error) {
    result = { ok: false, error: String(error) };
  } finally {
    auto.delete(meetingId);
  }
  if (!result.ok) {
    log(deps, 'перераспознавание не удалось, текст GigaAM остаётся', result.error);
    deps.show({ kind: 'failed', reason: 'error', retry });
    return 'error';
  }

  await refreshSummary(meetingId, deps);
  deps.replaced(meetingId);
  let stale = false;
  const stop = deps.watchStale(meetingId, (why) => {
    stale = true;
    log(deps, `«Вернуть» снят: ${why === 'trashed' ? 'встреча в корзине' : 'текст распознан заново'}`);
    unwatch();
    deps.hide();
  });
  stopWatch = stop;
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
export function runAfterMeeting(meetingId: string, folder: string, tally: EnglishTally | null, deps: EnglishDeps) {
  queue = queue
    .then(() => {
      if (!env) {
        log(deps, 'настройки распознавания недоступны, английский не проверен');
        return 'skip';
      }
      return afterMeeting(meetingId, folder, tally, env, deps);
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
