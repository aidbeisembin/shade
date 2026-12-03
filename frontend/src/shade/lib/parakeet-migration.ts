// Перевод с Parakeet первого запуска на языки встреч (решение владельца 30.11.2026, docs/ui/notifications.md).
//
// До версии с GigaAM ядро записывало Parakeet `parakeet-tdt-0.6b-v3-int8` при создании базы и на
// первом запуске (`complete_onboarding`), ручной выбор той же модели пишет то же самое: отличить по
// данным нельзя. Владелец решил: переводить всех, у кого эта модель и нет признаков ручного выбора.
// Признаки: другая модель Parakeet; любой ответ на предложение GigaAM (`shade.gigaam.offer`:
// отказ, согласие и возврат, новая установка); ожидающий вариант; отметка этого перевода.
//
// Цель по правилу умолчания (`defaultVariant` по языку интерфейса): русский → GigaAM, иначе
// Whisper Turbo с английским. Модель качается в фоне, до готовности распознаёт Parakeet. Готова:
// движок записывается, одна карточка «Распознавание обновлено» с «Вернуть». Нет сети: тихо,
// попытка при следующем запуске. «Вернуть»: снова Parakeet и больше не переводим.
//
// Отметка перевода: localStorage `shade.speech.parakeetMigration` (новый ключ Shade): `done`,
// `reverted` или `manual` (человек сам сменил движок, пока модель качалась). Есть отметка: не переводим.

import { DEFAULT_PARAKEET_MODEL } from '@/constants/modelDefaults';
import { defaultVariant, modelOf, targetOf, type SpeechModelSpec, type SpeechTarget } from '@/shade/lib/speech-variant';
import type { CurrentSpeech } from '@/shade/lib/speech-switch';

export const MIGRATION_KEY = 'shade.speech.parakeetMigration';
export type MigrationMark = 'done' | 'reverted' | 'manual';
export const MIGRATION_CARD_ID = 'speech-migrated';

/** Parakeet записан первым запуском (по правилу владельца). Чистая функция: проверяется тестом. */
export function isFirstRunParakeet(opts: {
  provider: string | null | undefined;
  model: string | null | undefined;
  offerAnswer: string | null;
  pending: boolean;
  mark: string | null;
}): boolean {
  if (opts.mark || opts.offerAnswer || opts.pending) return false;
  return opts.provider === 'parakeet' && opts.model === DEFAULT_PARAKEET_MODEL;
}

/** Цель перевода: вариант умолчания по языку интерфейса. */
export function migrationPlan(uiLang: string | null | undefined, current: CurrentSpeech): { target: SpeechTarget; spec: SpeechModelSpec } {
  const variant = defaultVariant(uiLang);
  return { target: targetOf(variant, current.language, current.model), spec: modelOf(variant, current.model) };
}

export type MigrationCard =
  | { kind: 'done'; target: SpeechTarget; revert: () => void }
  | { kind: 'reverted' }
  | { kind: 'revert-failed'; error: string };

export interface MigrationEnv {
  current(): CurrentSpeech;
  applyEngine(target: SpeechTarget): Promise<void>;
}

export interface MigrationDeps {
  uiLang(): string | null | undefined;
  obtain(spec: SpeechModelSpec): Promise<boolean>;
  writeMark(mark: MigrationMark): void;
  /** «Вернуть» значит «не нужно»: предложение GigaAM больше не показывается. */
  declineOffer(): void;
  show(card: MigrationCard): void;
  log(message: string, extra?: unknown): void;
}

export type MigrationOutcome = 'done' | 'offline' | 'changed' | 'error';

const key = (c: CurrentSpeech) => `${c.provider ?? ''}/${c.model ?? ''}`;
/** Журнал через внедрённую зависимость (имя `log`: проверка i18n не считает его интерфейсом). */
const log = (deps: MigrationDeps, message: string, extra?: unknown) => deps.log(message, extra);

export async function migrateFromParakeet(env: MigrationEnv, deps: MigrationDeps): Promise<MigrationOutcome> {
  const before = env.current();
  const { target, spec } = migrationPlan(deps.uiLang(), before);
  log(deps, `Parakeet первого запуска: качаю ${spec.model}, пока распознаёт Parakeet`);
  if (!(await deps.obtain(spec))) {
    log(deps, `${spec.model} не скачалась, попробую при следующем запуске`);
    return 'offline';
  }
  // Пока качалось, движок сменили руками: перевод не нужен
  if (key(env.current()) !== key(before)) {
    deps.writeMark('manual');
    log(deps, 'движок сменили, пока качалась модель: перевод не нужен');
    return 'changed';
  }
  try {
    await env.applyEngine(target);
  } catch (error) {
    log(deps, 'движок не записался, попробую при следующем запуске', error);
    return 'error';
  }
  deps.writeMark('done');
  const back: SpeechTarget = { provider: before.provider ?? 'parakeet', model: before.model ?? DEFAULT_PARAKEET_MODEL, language: before.language ?? target.language };
  deps.show({ kind: 'done', target, revert: () => void revertMigration(back, env, deps) });
  return 'done';
}

export async function revertMigration(back: SpeechTarget, env: MigrationEnv, deps: MigrationDeps): Promise<boolean> {
  try {
    await env.applyEngine(back);
  } catch (error) {
    log(deps, 'Parakeet не вернулся', error);
    deps.show({ kind: 'revert-failed', error: String(error) });
    return false;
  }
  deps.writeMark('reverted');
  deps.declineOffer();
  deps.show({ kind: 'reverted' });
  return true;
}

export function readMigrationMark(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage.getItem(MIGRATION_KEY);
  } catch {
    return null;
  }
}

export function writeMigrationMark(mark: MigrationMark) {
  try {
    window.localStorage.setItem(MIGRATION_KEY, mark);
  } catch {
    // localStorage недоступен: при следующем запуске перевод проверится снова, данные не страдают
  }
}
