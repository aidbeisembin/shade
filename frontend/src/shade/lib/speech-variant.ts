// Вариант языка встреч: какой движок распознаёт и какой язык он получает.
//
// Человек вариант не выбирает: он задаёт язык встреч и, если хочет, модель (решение владельца
// 04.12.2026, docs/case/decisions.md); вариант по ним выводит lib/speech-choice.ts. Варианты:
//  - «Русский» (ru): GigaAM v3, сам ставит пунктуацию, быстрее Whisper (час записи за 3 минуты, а не за 5), английские термины
//    пишет хуже (3 из 16 против 10 из 16 у Whisper); «Авто» для языка «Русский»;
//  - «Русский и английский» (ru-en): Whisper Turbo с языком `ru-en`: ядро выбирает ru или en для
//    каждой фразы (src-tauri whisper_engine/ru_en.rs); «Авто» для языка «Русский и английский»;
//  - «Английский» (en): Whisper Turbo с языком `en`; «Авто» для English;
//  - «Русский с английскими терминами» (ru-terms): Whisper Turbo с языком `ru`, то есть ручной
//    выбор Whisper Turbo при языке «Русский»;
//  - «Другой язык» (other): Whisper Turbo с языком из «Другой…» («Определять сам», немецкий и т. д.).
//
// Вариант не хранится отдельно: он выводится из пары «движок + язык встреч», которые уже хранит
// оригинал (`transcript_settings` в базе ядра и localStorage `primaryLanguage`). Иначе вариант и
// движок разошлись бы после ручного выбора. Parakeet и Whisper других размеров вариантом не
// считаются: это ручной выбор модели (lib/speech-choice.ts).

export type SpeechVariant = 'ru' | 'ru-terms' | 'ru-en' | 'en' | 'other';
export const SPEECH_VARIANTS: readonly SpeechVariant[] = ['ru', 'ru-terms', 'ru-en', 'en', 'other'];

/**
 * Язык встреч «Русского и английского» (значение `primaryLanguage`, новое; прежние не менялись).
 * Ядро понимает его в `MeetingLang::from_pref` и движке Whisper, до whisper.cpp оно не доходит.
 */
export const RU_EN_LANG = 'ru-en';


export const WHISPER_PROVIDER = 'localWhisper';
export const WHISPER_TURBO = 'large-v3-turbo-q5_0';
/**
 * Полная Turbo (1,5 ГБ) того же движка. Её выбирали вручную до варианта языка встреч: она тоже
 * считается Whisper Turbo, вариант её сохраняет и не просит качать q5_0.
 */
export const WHISPER_TURBO_FULL = 'large-v3-turbo';
export const GIGAAM_PROVIDER = 'gigaam';
export const PARAKEET_PROVIDER = 'parakeet';
export const GIGAAM_MODEL = 'gigaam-v3-e2e-rnnt';
export const TINYASR_MODEL = 'tinyasr-en-ru-uk';

/** Модель, которую надо скачать для варианта: движок, имя, размер для подписи (каталог ядра). */
export interface SpeechModelSpec {
  engine: 'whisper' | 'gigaam' | 'parakeet' | 'tinyasr';
  provider: typeof WHISPER_PROVIDER | typeof GIGAAM_PROVIDER | typeof PARAKEET_PROVIDER;
  model: string;
  mb: number;
}

export const WHISPER_TURBO_SPEC: SpeechModelSpec = { engine: 'whisper', provider: WHISPER_PROVIDER, model: WHISPER_TURBO, mb: 547 };
export const WHISPER_TURBO_FULL_SPEC: SpeechModelSpec = { engine: 'whisper', provider: WHISPER_PROVIDER, model: WHISPER_TURBO_FULL, mb: 1549 };
export const GIGAAM_SPEC: SpeechModelSpec = { engine: 'gigaam', provider: GIGAAM_PROVIDER, model: GIGAAM_MODEL, mb: 225 };

/**
 * TinyASR: черновик живого текста (src-tauri/src/audio/draft.rs) и карточка «Лёгкая». В настройки
 * пишется провайдером GigaAM со своим именем модели: прежняя версия Shade имени не смотрит и после
 * отката распознаёт на GigaAM, а незнакомый провайдер остановил бы у неё запись.
 */
export const TINYASR_SPEC: SpeechModelSpec = { engine: 'tinyasr', provider: GIGAAM_PROVIDER, model: TINYASR_MODEL, mb: 34 };

export function isTinyasr(provider: string | null | undefined, model: string | null | undefined): boolean {
  return provider === TINYASR_SPEC.provider && model === TINYASR_MODEL;
}

/**
 * Нужен ли определитель языка (Whisper tiny, 75 МБ): он находит английские фразы у GigaAM и у
 * «Лёгкой». Встреча на английском идёт на «Лёгкой» сразу по-английски, там он лишний.
 */
export function wantsGuard(provider: string | null | undefined, model: string | null | undefined, language: string | null | undefined): boolean {
  return provider === GIGAAM_PROVIDER && !(isTinyasr(provider, model) && language === 'en');
}

/**
 * Бывает ли у записи черновик: только русский и английский. То же правило в ядре
 * (`draft_language`); здесь оно решает, качать ли модель.
 */
export function wantsDraft(provider: string | null | undefined, language: string | null | undefined): boolean {
  if (provider === GIGAAM_PROVIDER) return true;
  return language === 'ru' || language === 'en' || language === RU_EN_LANG;
}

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
 * Вариант по сохранённым движку и языку; `null`: движок выбран вручную (TinyASR, Parakeet, модель
 * Whisper не Turbo, облачный провайдер оригинала).
 */
export function variantOf(provider: string | null | undefined, model: string | null | undefined, language: string | null | undefined): SpeechVariant | null {
  if (isTinyasr(provider, model)) return null;
  if (provider === GIGAAM_PROVIDER) return 'ru';
  if (provider !== WHISPER_PROVIDER || !isWhisperTurbo(model)) return null;
  if (language === 'ru') return 'ru-terms';
  if (language === RU_EN_LANG) return 'ru-en';
  if (language === 'en') return 'en';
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
  const language = variant === 'ru-en' ? RU_EN_LANG : variant === 'en' ? 'en' : 'ru';
  return { provider: spec.provider, model: spec.model, language };
}

// ─── Язык встреч по умолчанию (отметки до 04.12; вид выбора сменился, правило «Авто» то же) ───

/** Отмеченные языки встреч. Хотя бы один отмечен всегда. */
export interface MeetingLangs {
  ru: boolean;
  en: boolean;
}

/**
 * Отметки новой установки по языку интерфейса (решение владельца 30.11.2026): русский
 * интерфейс: «Русский» (GigaAM), английский: «English» (Whisper Turbo). Одна константа.
 */
export const DEFAULT_MEETING_LANGS: Record<'ru' | 'en', MeetingLangs> = {
  ru: { ru: true, en: false },
  en: { ru: false, en: true },
};

/** Правило: только русский: GigaAM; русский и английский: Whisper Turbo ru-en; только английский: Whisper Turbo en. */
export function variantOfLangs(langs: MeetingLangs): SpeechVariant {
  if (langs.ru && langs.en) return 'ru-en';
  return langs.en ? 'en' : 'ru';
}

/**
 * Отметки варианта. «Русский с английскими терминами» показывается отметкой «Русский» (движок
 * остаётся Whisper, пока человек не попросит выбирать по правилу); «Другой язык»: `null`.
 */
export function langsOfVariant(variant: SpeechVariant): MeetingLangs | null {
  switch (variant) {
    case 'ru':
    case 'ru-terms':
      return { ru: true, en: false };
    case 'ru-en':
      return { ru: true, en: true };
    case 'en':
      return { ru: false, en: true };
    case 'other':
      return null;
  }
}

/** Отметки по одному языку встреч (движок выбран вручную): `null`, если язык не ru, en или ru-en. */
export function langsOfLanguage(language: string | null | undefined): MeetingLangs | null {
  if (language === 'ru') return { ru: true, en: false };
  if (language === 'en') return { ru: false, en: true };
  if (language === RU_EN_LANG) return { ru: true, en: true };
  return null;
}

/** Нажатие на отметку. Последнюю снять нельзя: без языка движок не выбрать. */
export function toggleLang(langs: MeetingLangs, lang: keyof MeetingLangs): MeetingLangs {
  const next = { ...langs, [lang]: !langs[lang] };
  return next.ru || next.en ? next : langs;
}

/** Вариант по умолчанию для языка интерфейса (`ru`, `en`): по `DEFAULT_MEETING_LANGS`. */
export function defaultVariant(lang: string | null | undefined): SpeechVariant {
  return variantOfLangs(DEFAULT_MEETING_LANGS[lang === 'ru' ? 'ru' : 'en']);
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
