// Смена варианта языка встреч (язык встреч в «Общих», «Авто», GigaAM или Whisper Turbo в «Модели распознавания»):
// выбор ждёт, пока скачается его модель.
//
// Человек выбрал вариант, модель которого ещё не скачана: выбор запоминается как «ожидающий»
// (localStorage `shade.speech.pendingVariant`, новый ключ Shade), модель качается, а распознаёт
// прежний движок. Когда модель готова, SpeechKeeper записывает движок и язык (настройки ядра
// `transcript_settings` и `primaryLanguage`, форматы оригинала) и снимает ожидание. Окно
// закрыли посередине: при следующем запуске загрузка продолжится с места (докачка ядра).
// Во время записи движок уже выбран ядром на эту запись (live_engine_kind), новый заработает
// со следующей записи.
//
// Если за время ожидания движок выбрали вручную в «Дополнительно», ожидание снимается: ручной
// выбор новее.

import { useSyncExternalStore } from 'react';
import { cancelSpeechModel, ensureSpeechModel } from '@/shade/lib/speech-model';
import { modelOf, SPEECH_VARIANTS, targetOf, variantOf, type SpeechTarget, type SpeechVariant } from '@/shade/lib/speech-variant';

export const PENDING_KEY = 'shade.speech.pendingVariant';

export interface Pending {
  variant: SpeechVariant;
  /** Движок и модель в момент выбора: `provider/model`. Изменились не на цель: выбор ручной, ожидание снимается. */
  from: string;
  /** Язык, выбранный вместе с вариантом («Другой язык» в «Дополнительно»); нет: язык варианта. */
  language?: string;
}

export interface CurrentSpeech {
  provider: string | null | undefined;
  model: string | null | undefined;
  language: string | null | undefined;
}

const engineKey = (provider: string | null | undefined, model: string | null | undefined) => `${provider ?? ''}/${model ?? ''}`;

function parse(raw: string | null): Pending | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<Pending>;
    if (value && SPEECH_VARIANTS.includes(value.variant as SpeechVariant) && typeof value.from === 'string') {
      const language = typeof value.language === 'string' && value.language ? value.language : undefined;
      return language ? { variant: value.variant as SpeechVariant, from: value.from, language } : { variant: value.variant as SpeechVariant, from: value.from };
    }
  } catch {
    // испорченное значение: ожидания нет, прежний движок работает
  }
  return null;
}

let pending: Pending | null | undefined;
const subscribers = new Set<() => void>();

function read(): Pending | null {
  if (pending !== undefined) return pending;
  if (typeof window === 'undefined') return null;
  try {
    pending = parse(window.localStorage.getItem(PENDING_KEY));
  } catch {
    pending = null;
  }
  return pending;
}

function write(next: Pending | null) {
  pending = next;
  try {
    if (next) window.localStorage.setItem(PENDING_KEY, JSON.stringify(next));
    else window.localStorage.removeItem(PENDING_KEY);
  } catch {
    // localStorage недоступен: ожидание живёт до закрытия окна
  }
  subscribers.forEach((fn) => fn());
}

export function readPending(): Pending | null {
  return read();
}

export function clearPending() {
  if (read()) write(null);
}

export function usePendingVariant(): Pending | null {
  return useSyncExternalStore(
    (fn) => {
      subscribers.add(fn);
      return () => subscribers.delete(fn);
    },
    read,
    () => null,
  );
}

/** Что сделать с выбором варианта. Чистая функция: проверяется тестом. */
export type ChoicePlan =
  | { kind: 'nothing' }
  /** Тот же движок, другой язык: записать язык сразу. */
  | { kind: 'language'; language: string }
  /** Нужен другой движок или модель: ждать модель, потом записать всё. */
  | { kind: 'wait'; pending: Pending };

/**
 * `language`: язык, выбранный вместе с вариантом (только «Другой язык» из «Дополнительно»); без
 * него язык варианта.
 */
export function planChoice(variant: SpeechVariant, current: CurrentSpeech, language?: string): ChoicePlan {
  const target = targetOf(variant, language ?? current.language, current.model);
  const sameEngine = current.provider === target.provider && current.model === target.model;
  if (sameEngine) {
    if (current.language === target.language && variantOf(current.provider, current.model, current.language) === variant) return { kind: 'nothing' };
    return { kind: 'language', language: target.language };
  }
  const from = engineKey(current.provider, current.model);
  return { kind: 'wait', pending: language ? { variant, from, language } : { variant, from } };
}

/**
 * Выбор варианта в настройках, на первом запуске или из предложения GigaAM. Язык того же
 * движка возвращается вызывающему (он пишет его через ConfigContext); смена движка ставит
 * ожидание и начинает загрузку. Ненужная больше загрузка прежнего ожидания отменяется.
 */
export function chooseVariant(variant: SpeechVariant, current: CurrentSpeech, language?: string): ChoicePlan {
  const plan = planChoice(variant, current, language);
  const before = read();
  if (before && before.variant !== variant && modelOf(before.variant, current.model).model !== modelOf(variant, current.model).model) {
    cancelSpeechModel(modelOf(before.variant, current.model));
  }
  if (plan.kind === 'wait') {
    write(plan.pending);
    void ensureSpeechModel(modelOf(variant, current.model));
  } else {
    clearPending();
  }
  return plan;
}

/** Ожидание устарело: движок сменили вручную (не на цель ожидания). */
export function isStale(p: Pending, current: CurrentSpeech): boolean {
  const now = engineKey(current.provider, current.model);
  if (now === p.from) return false;
  const target = targetOf(p.variant, p.language ?? current.language, current.model);
  return now !== engineKey(target.provider, target.model);
}

/** Что записать, когда модель ожидающего варианта скачана. */
export function targetForPending(p: Pending, current: CurrentSpeech): SpeechTarget {
  return targetOf(p.variant, p.language ?? current.language, modelFrom(p));
}

/** Модель, что стояла в момент выбора (`provider/model`): полная Turbo сохраняется. */
function modelFrom(p: Pending): string {
  return p.from.slice(p.from.indexOf('/') + 1);
}

/** Модель, которую ждёт вариант (с учётом полной Turbo в момент выбора). */
export function pendingModel(p: Pending) {
  return modelOf(p.variant, modelFrom(p));
}

/** Только для тестов. */
export function resetPendingForTest() {
  pending = undefined;
  subscribers.clear();
}
