// Вариант языка встреч: какой движок распознаёт и какой язык он получает.
//
// Четыре варианта вместо выбора движка (решение штаба 29.11.2026, «Русский и английский» 30.11.2026; замер в docs/case/decisions.md):
//  - «Русский» (ru): GigaAM v3, сам ставит пунктуацию, втрое быстрее Whisper, английские термины
//    пишет хуже (3 из 16 против 10 из 16 у Whisper);
//  - «Русский с английскими терминами» (ru-terms): Whisper Turbo с языком `ru`;
//  - «Русский и английский» (ru-en): Whisper Turbo с языком `ru-en`: ядро выбирает ru или en для
//    каждой фразы (src-tauri whisper_engine/ru_en.rs), для уроков языка и встреч на двух языках;
//  - «Английский и другие» (other): Whisper Turbo с языком из настройки (English, «Определять сам»
//    или выбранный раньше код).
//
// Вариант не хранится отдельно: он выводится из пары «движок + язык встреч», которые уже хранит
// оригинал (`transcript_settings` в базе ядра и localStorage `primaryLanguage`). Иначе вариант и
// движок разошлись бы после ручного выбора в «Дополнительно». Parakeet и любая модель, выбранная
// вручную, вариантом не считаются: показывается «Выбрано вручную».

export type SpeechVariant = 'ru' | 'ru-terms' | 'ru-en' | 'other';
export const SPEECH_VARIANTS: readonly SpeechVariant[] = ['ru', 'ru-terms', 'ru-en', 'other'];

/**
 * Язык встреч «Русского и английского» (значение `primaryLanguage`, новое; прежние не менялись).
 * Ядро понимает его в `MeetingLang::from_pref` и движке Whisper, до whisper.cpp оно не доходит.
 */
export const RU_EN_LANG = 'ru-en';

/**
 * Вариант по умолчанию для русского языка системы или интерфейса. Новые установки на Whisper
 * Turbo (решение владельца). Чтобы русским по умолчанию шёл GigaAM, поменять одну строку: 'ru'.
 */
export const DEFAULT_RU_VARIANT: SpeechVariant = 'ru-terms';

export const WHISPER_PROVIDER = 'localWhisper';
export const WHISPER_TURBO = 'large-v3-turbo-q5_0';
/**
 * Полная Turbo (1,5 ГБ) того же движка. Её выбирали вручную до варианта языка встреч: она тоже
 * считается Whisper Turbo, вариант её сохраняет и не просит качать q5_0.
 */
export const WHISPER_TURBO_FULL = 'large-v3-turbo';
export const GIGAAM_PROVIDER = 'gigaam';
export const GIGAAM_MODEL = 'gigaam-v3-e2e-rnnt';

/** Модель, которую надо скачать для варианта: движок, имя, размер для подписи (каталог ядра). */
export interface SpeechModelSpec {
  engine: 'whisper' | 'gigaam';
  provider: typeof WHISPER_PROVIDER | typeof GIGAAM_PROVIDER;
  model: string;
  mb: number;
}

export const WHISPER_TURBO_SPEC: SpeechModelSpec = { engine: 'whisper', provider: WHISPER_PROVIDER, model: WHISPER_TURBO, mb: 547 };
export const WHISPER_TURBO_FULL_SPEC: SpeechModelSpec = { engine: 'whisper', provider: WHISPER_PROVIDER, model: WHISPER_TURBO_FULL, mb: 1549 };
export const GIGAAM_SPEC: SpeechModelSpec = { engine: 'gigaam', provider: GIGAAM_PROVIDER, model: GIGAAM_MODEL, mb: 225 };

/** Модель Whisper Turbo: сжатая (по умолчанию) или полная. */
export function isWhisperTurbo(model: string | null | undefined): boolean {
  return model === WHISPER_TURBO || model === WHISPER_TURBO_FULL;
}

/**
 * Модель варианта. `currentModel`: модель, что выбрана сейчас; у кого полная Turbo, Whisper-варианты
 * остаются на ней (без загрузки q5_0).
 */
export function modelOf(variant: SpeechVariant, currentModel?: string | null): SpeechModelSpec {
  if (variant === 'ru') return GIGAAM_SPEC;
  return currentModel === WHISPER_TURBO_FULL ? WHISPER_TURBO_FULL_SPEC : WHISPER_TURBO_SPEC;
}

/** Язык «Английского и других», когда человек переходит в него с русского. */
export const OTHER_DEFAULT_LANG = 'en';

/**
 * Вариант по сохранённым движку и языку; `null`: движок выбран вручную (Parakeet, модель
 * Whisper не Turbo, облачный провайдер оригинала).
 */
export function variantOf(provider: string | null | undefined, model: string | null | undefined, language: string | null | undefined): SpeechVariant | null {
  if (provider === GIGAAM_PROVIDER) return 'ru';
  if (provider !== WHISPER_PROVIDER || !isWhisperTurbo(model)) return null;
  if (language === 'ru') return 'ru-terms';
  if (language === RU_EN_LANG) return 'ru-en';
  return 'other';
}

export interface SpeechTarget {
  provider: string;
  model: string;
  language: string;
}

/**
 * Что записать в настройки для варианта. `currentLang`: язык встреч сейчас (для «Английского и
 * других»); `currentModel`: модель сейчас (полная Turbo сохраняется).
 */
export function targetOf(variant: SpeechVariant, currentLang: string | null | undefined, currentModel?: string | null): SpeechTarget {
  const spec = modelOf(variant, currentModel);
  if (variant === 'other') {
    const keep = currentLang && currentLang !== 'ru' && currentLang !== RU_EN_LANG ? currentLang : OTHER_DEFAULT_LANG;
    return { provider: spec.provider, model: spec.model, language: keep };
  }
  return { provider: spec.provider, model: spec.model, language: variant === 'ru-en' ? RU_EN_LANG : 'ru' };
}

/** Вариант по умолчанию для языка системы или интерфейса (`ru`, `en`, код ISO). */
export function defaultVariant(lang: string | null | undefined): SpeechVariant {
  return lang === 'ru' ? DEFAULT_RU_VARIANT : 'other';
}

// ─── Предложение GigaAM тем, кто уже пользуется Shade ───

/**
 * Ответ на предложение: `declined` (крестик), `accepted` («Попробовать»), `onboarding` (новая
 * установка выбрала вариант на первом запуске, предлагать нечего).
 */
export const GIGAAM_OFFER_KEY = 'shade.gigaam.offer';

export type OfferAnswer = 'declined' | 'accepted' | 'onboarding';

/**
 * Показать ли предложение: один раз, только тем, у кого язык встреч русский и GigaAM ещё не
 * выбрана, и только у тех, кто прошёл первый запуск до этой версии (новая установка выбрала
 * вариант на первом запуске и сохранила ответ `onboarding`).
 * Во время записи не показывается: придёт при следующем запуске.
 */
export function shouldOfferGigaam(opts: {
  answer: string | null;
  provider: string | null | undefined;
  language: string | null | undefined;
  onboarded: boolean;
  recording: boolean;
}): boolean {
  // Любой сохранённый ответ: больше не спрашиваем
  if (opts.answer) return false;
  if (!opts.onboarded || opts.recording) return false;
  if (!opts.provider || opts.provider === GIGAAM_PROVIDER) return false;
  return opts.language === 'ru';
}

export function readOfferAnswer(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage.getItem(GIGAAM_OFFER_KEY);
  } catch {
    return null;
  }
}

export function saveOfferAnswer(answer: OfferAnswer): void {
  try {
    window.localStorage.setItem(GIGAAM_OFFER_KEY, answer);
  } catch {
    // localStorage недоступен: предложение покажется ещё раз при следующем запуске, данные не страдают
  }
}

// ─── Замена GigaAM на время записи (событие ядра transcription-engine-fallback) ───

/** Почему GigaAM не готова: `kind` из ядра (gigaam_engine/commands.rs, GigaamNotReady). */
export type FallbackKind = 'missing' | 'downloading' | 'damaged' | 'load_failed';

export function fallbackKind(kind: unknown): FallbackKind {
  return kind === 'missing' || kind === 'downloading' || kind === 'damaged' ? kind : 'load_failed';
}
