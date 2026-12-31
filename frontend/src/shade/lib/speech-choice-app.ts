// Исполнение выбора языка встреч и модели (правила в speech-choice.ts).
//
//  - «Авто», GigaAM и Whisper Turbo это варианты speech-switch.ts: тот же движок меняет язык сразу,
//    другой ждёт загрузки модели (ожидание в `shade.speech.pendingVariant`, переживает перезапуск),
//    до конца загрузки распознаёт прежняя.
//  - Parakeet и Whisper других размеров («Другие модели»): скачанная записывается сразу; нескачанная
//    качается, распознаёт прежняя, а запись движка ждёт конца загрузки здесь, в памяти (SpeechKeeper
//    вызывает settleManual). Окно закрыли посередине: выбор не сохранится (новый ключ задача
//    запрещает), скачанная часть останется на диске, повторный выбор продолжит загрузку с места.
//    Так же было у секции оригинала «Ручной выбор модели».
//  - Смена языка, когда модель «Авто» ещё качается: текущая модель понимает новый язык - язык
//    записывается сразу, модель меняется после загрузки; не понимает - язык ждёт вместе с моделью.
//  - Смена языка, при которой ручная модель не подходит: «Авто» и одна карточка в стопке с причиной и
//    «Вернуть» (прежние язык и модель), docs/ui/notifications.md, №23.
//
// Зависимости внедряются: случаи проверяются тестом без ядра (speech-choice.test.ts).

import { useSyncExternalStore } from 'react';
import {
  autoModelId,
  languageNow,
  planLanguage,
  planModel,
  shownSpeech,
  type ModelId,
  type PendingView,
  type Speech,
  type Unfit,
} from './speech-choice';
import type { ChoicePlan, Pending } from './speech-switch';
import type { SpeechModelSpec, SpeechTarget, SpeechVariant } from './speech-variant';

export interface ChoiceDeps {
  readPending(): Pending | null;
  chooseVariant(variant: SpeechVariant, current: Speech, language?: string): ChoicePlan;
  clearPending(): void;
  /** Модель ожидающего варианта (чтобы отменить её загрузку). */
  pendingModel(p: Pending): SpeechModelSpec;
  /** Язык встреч сразу (ConfigContext.setSelectedLanguage: localStorage и ядро). */
  setLanguage(code: string): void;
  /** Движок, модель и язык сразу (модель уже скачана). Ошибку не скрывает. */
  applyEngine(target: SpeechTarget): Promise<void>;
  check(spec: SpeechModelSpec): Promise<boolean>;
  ensure(spec: SpeechModelSpec): void;
  cancel(spec: SpeechModelSpec): void;
  showConflict(card: ConflictCard): void;
  log(message: string, extra?: unknown): void;
}

export type ConflictCard =
  | { kind: 'reset'; from: ModelId; to: ModelId; reason: Unfit; revert: () => void }
  | { kind: 'reverted' }
  | { kind: 'revert-failed'; error: string };

// ─── Ручная модель, которая качается (в памяти) ───

export interface ManualPending {
  spec: SpeechModelSpec;
  /** Движок в момент выбора `provider/model`: сменился не на цель - выбор устарел. */
  from: string;
}

const key = (provider: string | null | undefined, model: string | null | undefined) => `${provider ?? ''}/${model ?? ''}`;

let manual: ManualPending | null = null;
const subscribers = new Set<() => void>();

function setManual(next: ManualPending | null) {
  manual = next;
  subscribers.forEach((fn) => fn());
}

export function readManual(): ManualPending | null {
  return manual;
}

export function useManualPending(): ManualPending | null {
  return useSyncExternalStore(
    (fn) => {
      subscribers.add(fn);
      return () => subscribers.delete(fn);
    },
    () => manual,
    () => null,
  );
}

/** Только для тестов. */
export function resetManualForTest() {
  manual = null;
  subscribers.clear();
}

/** Что ждёт загрузки сейчас: вариант или ручная модель. */
export function pendingView(pending: Pending | null, manualPending: ManualPending | null = manual): PendingView | null {
  if (manualPending) return { manual: manualPending.spec };
  if (pending) return pending.language ? { variant: pending.variant, language: pending.language } : { variant: pending.variant };
  return null;
}

/** Журнал через зависимости (в тесте молчит). */
function log(deps: ChoiceDeps, message: string, extra?: unknown) {
  deps.log(message, extra);
}

function dropManual(deps: ChoiceDeps) {
  if (!manual) return;
  deps.cancel(manual.spec);
  setManual(null);
}

function dropPending(deps: ChoiceDeps) {
  const p = deps.readPending();
  if (!p) return;
  deps.cancel(deps.pendingModel(p));
  deps.clearPending();
}

function runVariant(variant: SpeechVariant, language: string | undefined, current: Speech, deps: ChoiceDeps): ChoicePlan {
  dropManual(deps);
  const plan = deps.chooseVariant(variant, current, language);
  if (plan.kind === 'language') deps.setLanguage(plan.language);
  return plan;
}

async function runManual(spec: SpeechModelSpec, current: Speech, deps: ChoiceDeps): Promise<void> {
  dropPending(deps);
  if (manual && manual.spec.model !== spec.model) dropManual(deps);
  // Выбрали то, что уже записано (передумали, пока качалась другая): ждать нечего
  if (current.provider === spec.provider && current.model === spec.model) {
    setManual(null);
    return;
  }
  if (await deps.check(spec)) {
    setManual(null);
    await deps.applyEngine({ provider: spec.provider, model: spec.model, language: current.language ?? 'auto' });
    log(deps, `модель выбрана вручную: ${spec.provider}/${spec.model}`);
    return;
  }
  setManual({ spec, from: key(current.provider, current.model) });
  deps.ensure(spec);
  log(deps, `модель выбрана вручную, качается: ${spec.provider}/${spec.model}; пока распознаёт ${key(current.provider, current.model)}`);
}

/** Выбор в «Модели распознавания». */
export async function chooseModel(choice: 'auto' | ModelId, current: Speech, deps: ChoiceDeps): Promise<void> {
  const shown = shownSpeech(current, pendingView(deps.readPending()));
  const plan = planModel(choice, shown);
  if (plan.kind === 'variant') runVariant(plan.variant, plan.language, current, deps);
  else if (plan.kind === 'manual') await runManual(plan.spec, current, deps);
}

/** Смена языка встреч («Общие»). */
export function chooseLanguage(next: string, current: Speech, deps: ChoiceDeps): void {
  const shown = shownSpeech(current, pendingView(deps.readPending()));
  const plan = planLanguage(shown, next);
  switch (plan.kind) {
    case 'nothing':
      return;
    case 'variant': {
      const run = runVariant(plan.variant, plan.language, current, deps);
      // Модель «Авто» ждёт загрузки, а текущая понимает новый язык: язык сразу, модель потом
      if (run.kind === 'wait' && languageNow(current, next)) {
        deps.setLanguage(next);
        log(deps, `язык ${next} сразу на ${key(current.provider, current.model)}, модель «Авто» после загрузки`);
      }
      return;
    }
    case 'language':
      deps.setLanguage(plan.language);
      return;
    case 'reset': {
      // Ручная модель не подходит языку: «Авто», а «Вернуть» ставит записанные язык и модель
      const before = { provider: current.provider, model: current.model, language: current.language };
      runVariant(plan.variant, plan.language, current, deps);
      log(deps, `модель ${plan.from} не подходит языку ${next} (${plan.reason}): снова «Авто»`);
      deps.showConflict({
        kind: 'reset',
        from: plan.from,
        to: autoModelId(next),
        reason: plan.reason,
        revert: () => void revert(before, deps),
      });
      return;
    }
  }
}

/** Отказались качать модель для нового языка, а нынешняя его понимает: меняется только язык. */
export function chooseLanguageOnly(next: string, deps: ChoiceDeps): void {
  dropPending(deps);
  dropManual(deps);
  deps.setLanguage(next);
  log(deps, `язык ${next}, модель прежняя: качать другую не стали`);
}

async function revert(before: Speech, deps: ChoiceDeps): Promise<void> {
  dropPending(deps);
  dropManual(deps);
  if (!before.provider || !before.model) {
    if (before.language) deps.setLanguage(before.language);
    deps.showConflict({ kind: 'reverted' });
    return;
  }
  try {
    await deps.applyEngine({ provider: before.provider, model: before.model, language: before.language ?? 'auto' });
    log(deps, `возвращены язык ${before.language} и модель ${before.provider}/${before.model}`);
    deps.showConflict({ kind: 'reverted' });
  } catch (error) {
    deps.showConflict({ kind: 'revert-failed', error: String(error) });
  }
}

/**
 * Ручная модель докачалась: записать. Движок за это время сменили иначе (вариант, первый запуск) -
 * выбор устарел, снимается. Вызывает SpeechKeeper при каждой смене состояния.
 */
export async function settleManual(current: Speech, ready: boolean, deps: ChoiceDeps): Promise<'wait' | 'applied' | 'stale' | 'none' | 'failed'> {
  const m = manual;
  if (!m) return 'none';
  if (key(current.provider, current.model) !== m.from) {
    setManual(null);
    return key(current.provider, current.model) === key(m.spec.provider, m.spec.model) ? 'applied' : 'stale';
  }
  if (!ready) return 'wait';
  setManual(null);
  try {
    await deps.applyEngine({ provider: m.spec.provider, model: m.spec.model, language: current.language ?? 'auto' });
    return 'applied';
  } catch (error) {
    log(deps, 'ручная модель не записалась', error);
    return 'failed';
  }
}
