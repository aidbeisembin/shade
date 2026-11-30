// «Услышан английский» (решение владельца 30.11.2026, docs/ui/notifications.md): встреча записана на
// GigaAM, а определитель ядра (whisper_engine/lang_guard.rs, маленькая Whisper tiny) услышал в ней
// английскую речь выше порога. После остановки Shade сама: докачивает Whisper Turbo, распознаёт
// встречу заново в режиме ru-en, ставит отметку «English» (вариант ru-en) и показывает одну карточку
// в углу с «Вернуть». Нет сети или ошибка: та же карточка с «Повторить», текст GigaAM остаётся.
//
// «Вернуть»: прежний текст из файла previous (команда ядра restore_previous_transcript_command,
// переживает перезапуск) и прежний движок. Карточка одна, id `english-heard`: ход, итог и ошибка
// заменяют друг друга на месте.
//
// Зависимости внедряются: поток проверяется тестом без ядра (english-heard.test.ts).

import { modelOf, targetOf, variantOf, WHISPER_PROVIDER, type SpeechModelSpec, type SpeechTarget, type SpeechVariant } from '@/shade/lib/speech-variant';
import type { CurrentSpeech } from '@/shade/lib/speech-switch';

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
 * Переходить ли. Только встреча на GigaAM с работавшим определителем и порогом; выбран сейчас
 * «Русский» или уже «Русский и английский» (переход прошлой встречи). Другой выбор человека
 * (English, ручной движок) не трогаем.
 */
export function shouldSwitch(tally: EnglishTally | null | undefined, variant: SpeechVariant | null): boolean {
  if (!tally || !tally.guard_ready || !tally.heard) return false;
  return variant === 'ru' || variant === 'ru-en';
}

export type EnglishCard =
  | { kind: 'working'; step: 'download' | 'rerec' }
  | { kind: 'done'; revert: () => void }
  | { kind: 'failed'; reason: 'offline' | 'error'; retry: () => void }
  | { kind: 'reverted' }
  | { kind: 'revert-failed'; error: string };

export interface EnglishEnv {
  current(): CurrentSpeech;
  /** Записать движок и язык (настройки ядра и ConfigContext). */
  applyEngine(target: SpeechTarget): Promise<void>;
}

export interface EnglishDeps {
  /** Скачать модель и дождаться: false - нет сети или сбой загрузки. */
  obtain(spec: SpeechModelSpec): Promise<boolean>;
  /** Распознать встречу заново и дождаться события ядра по ней. */
  rerecognize(args: { meetingId: string; meetingFolderPath: string; language: string; model: string; provider: string }): Promise<{ ok: true } | { ok: false; error: string }>;
  restore(meetingId: string, folder: string): Promise<void>;
  show(card: EnglishCard): void;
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

const targetFrom = (c: CurrentSpeech): SpeechTarget | null =>
  c.provider && c.model ? { provider: c.provider, model: c.model, language: c.language ?? 'ru' } : null;

/** После сохранения встречи: проверить счёт и, если нужно, перейти. */
export async function afterMeeting(meetingId: string, folder: string, tally: EnglishTally | null, env: EnglishEnv, deps: EnglishDeps): Promise<EnglishOutcome> {
  const now = env.current();
  if (!shouldSwitch(tally, variantOf(now.provider, now.model, now.language))) return 'skip';
  log(deps, `английский услышан: ${tally?.en_seconds.toFixed(0)} с в ${tally?.en_chunks} кусках из ${tally?.judged_chunks}`);
  return switchToRuEn(meetingId, folder, env, deps);
}

/** Перейти на «Русский и английский» и распознать встречу заново. Повтор: та же функция. */
export async function switchToRuEn(meetingId: string, folder: string, env: EnglishEnv, deps: EnglishDeps): Promise<EnglishOutcome> {
  const before = env.current();
  const target = targetOf('ru-en', before.language, before.model);
  const retry = () => void switchToRuEn(meetingId, folder, env, deps);

  deps.show({ kind: 'working', step: 'download' });
  if (!(await deps.obtain(modelOf('ru-en', before.model)))) {
    log(deps, 'Whisper Turbo не скачалась, текст GigaAM остаётся');
    deps.show({ kind: 'failed', reason: 'offline', retry });
    return 'offline';
  }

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

  // Отметка «English»: движок и язык со следующей записи. Не записались - текст уже новый, в журнал
  const was = env.current();
  if (variantOf(was.provider, was.model, was.language) !== 'ru-en') {
    await env.applyEngine(target).catch((error) => log(deps, 'отметка English не записалась', error));
  }
  const back = targetFrom(before);
  deps.show({ kind: 'done', revert: () => void revert(meetingId, folder, back, env, deps) });
  return 'done';
}

/** «Вернуть»: прежний текст и прежний движок (если он был «Русский»). */
export async function revert(meetingId: string, folder: string, back: SpeechTarget | null, env: EnglishEnv, deps: EnglishDeps): Promise<boolean> {
  try {
    await deps.restore(meetingId, folder);
  } catch (error) {
    log(deps, 'текст не вернулся', error);
    deps.show({ kind: 'revert-failed', error: String(error) });
    return false;
  }
  deps.replaced(meetingId);
  if (back && variantOf(back.provider, back.model, back.language) === 'ru') {
    await env.applyEngine(back).catch((error) => log(deps, 'прежний движок не записался', error));
  }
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
    .catch((error) => log(deps, 'переход на «Русский и английский» прерван', error));
  return queue;
}

/** Только для тестов. */
export function resetEnglishForTest() {
  env = null;
  queue = Promise.resolve();
  auto.clear();
}
