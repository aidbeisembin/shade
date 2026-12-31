// Язык встреч и модель распознавания: два вопроса (решение владельца 04.12.2026, docs/case/decisions.md,
// отменяет отметки «Русский» и «English» от 30.11).
//
// Язык встреч задаёт человек (Настройки → Общие): «Русский», «English», «Русский и английский»,
// «Другой…». Модель человек выбирает сам (Настройки → Распознавание), выбор ничем не закрыт (владелец
// 28.12.2026, переключатель «Выбирать модель автоматически» убран). Shade ставит модель сама только в
// двух случаях: на первом запуске и когда сменили язык встреч: Русский → GigaAM; English → Whisper
// Turbo; Русский и английский → Whisper Turbo `ru-en`; Другой → Whisper Turbo на этом языке. Ниже это
// зовётся «Авто»: слова на экране нет, только в коде. Метка «Рекомендуем» считается отдельно
// (recommendedModelId): на русском Mac она у GigaAM и при «Обоих».
//
// Новых ключей нет. Язык это `primaryLanguage` (оригинал), модель это `transcript_settings` ядра.
// «Авто» не хранится, а выводится: модель совпадает с той, что выбрало бы «Авто» для языка, - «Авто»;
// иначе ручной выбор. Цена: ручной выбор той же модели, что выбрало бы «Авто», от «Авто» не отличить.
// Полная Turbo (`large-v3-turbo`) считается Whisper Turbo (как в speech-variant.ts).
//
// Здесь только чистые функции: что показать и что сделать. Исполняет speech-choice-app.ts.

import type { StringKey } from '../strings';
import { GUARD_SPEC } from './english-heard';
import {
  GIGAAM_PROVIDER,
  GIGAAM_SPEC,
  isTinyasr,
  isWhisperTurbo,
  modelOf,
  PARAKEET_PROVIDER,
  RU_EN_LANG,
  targetOf,
  TINYASR_SPEC,
  wantsDraft,
  wantsGuard,
  WHISPER_PROVIDER,
  WHISPER_TURBO_FULL_SPEC,
  WHISPER_TURBO_SPEC,
  type SpeechModelSpec,
  type SpeechVariant,
} from './speech-variant';

/** Язык встреч одним выбором. `other`: любой код, кроме ru, en и ru-en («Определять сам», немецкий…). */
export type LangKind = 'ru' | 'en' | 'ru-en' | 'other';
export const LANG_KINDS: readonly LangKind[] = ['ru', 'en', 'ru-en', 'other'];

/** Таблетки языка встреч в «Общих» (чистка настроек 04.12.2026): «Русский», «English», «Оба», «Другой…». */
export const LANG_SEGMENT = { ru: 'langOptRu', en: 'langOptEn', 'ru-en': 'langOptBoth', other: 'langOptOther' } as const satisfies Record<LangKind, StringKey>;
/** Подпись под языком встреч: одна, меняется с выбором. */
export const LANG_CAPTION = { ru: 'langOptRuHint', en: 'langCapEn', 'ru-en': 'langOptRuEnHint', other: 'langCapOther' } as const satisfies Record<LangKind, StringKey>;

/** Код «Другого…» по умолчанию, пока человек не выбрал язык в списке: Whisper определяет сам. */
export const OTHER_DEFAULT_CODE = 'auto';

export function langKind(code: string | null | undefined): LangKind {
  if (code === 'ru') return 'ru';
  if (code === 'en') return 'en';
  if (code === RU_EN_LANG) return 'ru-en';
  return 'other';
}

/** Код `primaryLanguage` для пункта выбора; «Другой…» сохраняет уже заданный другой язык. */
export function codeOfKind(kind: LangKind, current: string | null | undefined): string {
  if (kind === 'ru') return 'ru';
  if (kind === 'en') return 'en';
  if (kind === 'ru-en') return RU_EN_LANG;
  return current && langKind(current) === 'other' ? current : OTHER_DEFAULT_CODE;
}

// ─── Модели ───

export type ModelId =
  | 'gigaam'
  | 'whisper-turbo'
  | 'tinyasr'
  | 'parakeet'
  | 'whisper-large'
  | 'whisper-medium'
  | 'whisper-small'
  | 'whisper-base'
  | 'whisper-tiny';

/** Карточки над «Частыми словами». */
export const MAIN_MODELS: readonly ModelId[] = ['gigaam', 'whisper-turbo', 'tinyasr'];
/** В свёрнутом «Другие модели». */
export const OTHER_MODELS: readonly ModelId[] = ['parakeet', 'whisper-large', 'whisper-medium', 'whisper-small', 'whisper-base', 'whisper-tiny'];

/**
 * TinyASR точнее их обеих на русском и английском и меньше весит (docs/case/metrics.md, «Маленькие
 * модели»), поэтому на таких встречах их не предлагаем. Выбрана или скачана: остаётся в списке.
 */
const OUTDONE_BY_TINYASR: readonly ModelId[] = ['parakeet', 'whisper-tiny'];

/** Что показать в «Модели распознавания». `onDisk`: скачанные, кроме определителя языка. */
export function shownModels(language: string | null | undefined, selected: ModelId | null, onDisk: readonly ModelId[]): { main: ModelId[]; others: ModelId[] } {
  const light = unfitReason('tinyasr', language) === null;
  return {
    main: MAIN_MODELS.filter((id) => id !== 'tinyasr' || light || selected === id),
    others: OTHER_MODELS.filter((id) => !light || !OUTDONE_BY_TINYASR.includes(id) || selected === id || onDisk.includes(id)),
  };
}

const whisper = (model: string, mb: number): SpeechModelSpec => ({ engine: 'whisper', provider: WHISPER_PROVIDER, model, mb });

/**
 * Модель карточки по умолчанию (если у человека не стоит другая модель того же семейства) и
 * все имена семейства. Размеры из каталога ядра (`WHISPER_MODEL_CATALOG` в config.rs,
 * `PARAKEET_MODEL_SPECS` в parakeet_engine.rs): сжатые версии оригинала тоже узнаются.
 */
const FAMILIES: Record<Exclude<ModelId, 'gigaam' | 'whisper-turbo' | 'tinyasr'>, { spec: SpeechModelSpec; names: readonly string[] }> = {
  parakeet: { spec: { engine: 'parakeet', provider: PARAKEET_PROVIDER, model: 'parakeet-tdt-0.6b-v3-int8', mb: 670 }, names: [] },
  'whisper-large': { spec: whisper('large-v3', 2951), names: ['large-v3', 'large-v3-q5_0'] },
  'whisper-medium': { spec: whisper('medium', 1463), names: ['medium', 'medium-q5_0'] },
  'whisper-small': { spec: whisper('small', 466), names: ['small', 'small-q5_1'] },
  'whisper-base': { spec: whisper('base', 142), names: ['base', 'base-q5_1'] },
  'whisper-tiny': { spec: whisper('tiny', 74), names: ['tiny', 'tiny-q5_1'] },
};

/** Какая это карточка; `null`: модель не из списка (облачный провайдер оригинала, неизвестное имя). */
export function modelIdOf(provider: string | null | undefined, model: string | null | undefined): ModelId | null {
  if (isTinyasr(provider, model)) return 'tinyasr';
  if (provider === GIGAAM_PROVIDER) return 'gigaam';
  if (provider === PARAKEET_PROVIDER) return 'parakeet';
  if (provider !== WHISPER_PROVIDER || !model) return null;
  if (isWhisperTurbo(model)) return 'whisper-turbo';
  for (const [id, family] of Object.entries(FAMILIES)) {
    if (family.names.includes(model)) return id as ModelId;
  }
  return null;
}

/**
 * Модель карточки. `currentModel`: модель, что стоит сейчас; если она того же семейства (полная
 * Turbo, сжатая Whisper, Parakeet v2), карточка про неё, и качать другую не надо.
 */
export function specOf(id: ModelId, currentProvider?: string | null, currentModel?: string | null): SpeechModelSpec {
  if (id === 'gigaam') return GIGAAM_SPEC;
  if (id === 'tinyasr') return TINYASR_SPEC;
  if (id === 'whisper-turbo') return currentModel === WHISPER_TURBO_FULL_SPEC.model ? WHISPER_TURBO_FULL_SPEC : WHISPER_TURBO_SPEC;
  const family = FAMILIES[id];
  if (currentModel && currentModel !== family.spec.model && modelIdOf(currentProvider, currentModel) === id) {
    // Один объект на модель: экран держит spec в зависимостях эффектов (проверка модели), новый
    // объект на каждый вызов зацикливал проверку и перерисовку
    const cacheKey = `${id}/${currentModel}`;
    let spec = SPEC_CACHE.get(cacheKey);
    if (!spec) {
      spec = { ...family.spec, model: currentModel, mb: id === 'parakeet' ? 661 : family.spec.mb };
      SPEC_CACHE.set(cacheKey, spec);
    }
    return spec;
  }
  return family.spec;
}

const SPEC_CACHE = new Map<string, SpeechModelSpec>();

/** Что выбрало бы «Авто» для языка. */
export function autoModelId(language: string | null | undefined): ModelId {
  return langKind(language) === 'ru' ? 'gigaam' : 'whisper-turbo';
}

/** Русский человек: русский интерфейс или русский первым в языках macOS (`systemLanguageCode`). */
export function prefersRussian(ui: string | null | undefined, system: string | null | undefined): boolean {
  return ui === 'ru' || system === 'ru';
}

/**
 * У какой карточки «Рекомендуем» (владелец 28.12.2026: «если стоит русский, рекомендовать GigaAM»).
 * У русского человека это GigaAM и при «Обоих», и пока язык не задан: английский во встрече Shade
 * замечает и распознаёт заново сам (english-heard.ts). Язык встреч задан другим (English, немецкий):
 * Whisper Turbo, GigaAM его не понимает.
 */
export function recommendedModelId(language: string | null | undefined, russian: boolean): ModelId {
  const kind = langKind(language);
  if (kind === 'ru') return 'gigaam';
  const open = kind === 'ru-en' || !language || language === OTHER_DEFAULT_CODE;
  return russian && open ? 'gigaam' : 'whisper-turbo';
}

/** Чего модель не умеет для языка (выбору не мешает, причина в описании); `null`: подходит. */
export type Unfit = 'noEnglish' | 'onlyRussian' | 'onlyRuEn' | 'noLanguage';

export function unfitReason(id: ModelId, language: string | null | undefined): Unfit | null {
  const kind = langKind(language);
  if (id === 'gigaam') {
    if (kind === 'ru') return null;
    return kind === 'other' ? 'onlyRussian' : 'noEnglish';
  }
  if (id === 'tinyasr') return kind === 'other' ? 'onlyRuEn' : null;
  // Parakeet языка не принимает, на каждом куске решает сам (lib/speech-model.ts): русский и
  // английский он знает, «Определять сам» и есть его способ; держать заданный другой язык не умеет
  if (id === 'parakeet') return kind === 'other' && language !== OTHER_DEFAULT_CODE ? 'noLanguage' : null;
  return null;
}

/** Выбор модели на экране: «Авто», карточка или модель не из списка (`unknown`, показывается её имя). */
export type ModelChoice = 'auto' | ModelId | 'unknown';

export function modelChoiceOf(provider: string | null | undefined, model: string | null | undefined, language: string | null | undefined): ModelChoice {
  const id = modelIdOf(provider, model);
  if (!id) return 'unknown';
  return id === autoModelId(language) ? 'auto' : id;
}

// ─── Варианты (speech-switch.ts умеет ждать их модель) ───

/** Whisper Turbo на языке. */
export function turboVariant(language: string | null | undefined): SpeechVariant {
  const kind = langKind(language);
  if (kind === 'ru') return 'ru-terms';
  if (kind === 'en') return 'en';
  if (kind === 'ru-en') return 'ru-en';
  return 'other';
}

/** Вариант «Авто» для языка. */
export function autoVariant(language: string | null | undefined): SpeechVariant {
  return langKind(language) === 'ru' ? 'ru' : turboVariant(language);
}

export interface Speech {
  provider: string | null | undefined;
  model: string | null | undefined;
  language: string | null | undefined;
}

/** Ожидающий вариант (speech-switch.ts) или ручная модель, которая качается. */
export interface PendingView {
  variant?: SpeechVariant;
  /** Язык «Другого…» вместе с вариантом. */
  language?: string;
  /** Ручная модель (Parakeet, Whisper других размеров), ждёт загрузки. */
  manual?: SpeechModelSpec;
}

/**
 * Что показать: выбор, который ждёт модель, главнее записанного (так экран не прыгает назад, пока
 * качается). Язык ожидающего варианта: его язык («Другой…» хранит свой).
 */
export function shownSpeech(current: Speech, pending: PendingView | null): Speech {
  if (pending?.manual) return { provider: pending.manual.provider, model: pending.manual.model, language: current.language };
  if (pending?.variant) {
    const target = targetOf(pending.variant, pending.language ?? current.language, current.model);
    return { provider: target.provider, model: target.model, language: target.language };
  }
  return current;
}

/** Действие для speech-choice-app.ts. */
export type Plan =
  /** Вариант: chooseVariant(variant, current, language); тот же движок меняет только язык, другой ждёт модель. */
  | { kind: 'variant'; variant: SpeechVariant; language?: string }
  /** Ручная модель остаётся, меняется только язык. */
  | { kind: 'language'; language: string }
  /** Ручная модель (Parakeet, Whisper других размеров): записать, когда скачана. */
  | { kind: 'manual'; spec: SpeechModelSpec }
  /** Ручная модель не подходит новому языку: «Авто» и карточка с «Вернуть». */
  | { kind: 'reset'; variant: SpeechVariant; language?: string; from: ModelId; reason: Unfit }
  | { kind: 'nothing' };

function variantPlan(variant: SpeechVariant, language: string): Plan {
  return variant === 'other' ? { kind: 'variant', variant, language } : { kind: 'variant', variant };
}

/**
 * Смена языка встреч. `shown`: что показано (shownSpeech). «Авто» идёт за языком; ручная модель,
 * которая подходит, остаётся; не подходит - «Авто» и карточка.
 */
export function planLanguage(shown: Speech, next: string): Plan {
  if (next === shown.language) return { kind: 'nothing' };
  const choice = modelChoiceOf(shown.provider, shown.model, shown.language);
  if (choice === 'auto') return variantPlan(autoVariant(next), next);
  // Модель не из списка (облачный провайдер оригинала): не трогаем, только язык
  if (choice === 'unknown') return { kind: 'language', language: next };
  const reason = unfitReason(choice, next);
  if (reason) {
    const auto = variantPlan(autoVariant(next), next) as { variant: SpeechVariant; language?: string };
    return { kind: 'reset', variant: auto.variant, ...(auto.language ? { language: auto.language } : {}), from: choice, reason };
  }
  if (choice === 'whisper-turbo') return variantPlan(turboVariant(next), next);
  if (choice === 'gigaam') return variantPlan('ru', next);
  return { kind: 'language', language: next };
}

/**
 * Язык встреч записать сразу, не дожидаясь модели «Авто»: текущая модель понимает новый язык
 * (разбор штаба 04.12). English + Turbo → «Русский», GigaAM не скачана: Turbo сразу распознаёт
 * по-русски, GigaAM включится, когда скачается. Не понимает (GigaAM → English) - язык ждёт модель.
 */
export function languageNow(current: Speech, next: string): boolean {
  if (current.language === next) return false;
  const id = modelIdOf(current.provider, current.model);
  return id !== null && unfitReason(id, next) === null;
}

/**
 * Какая модель понадобится, если нажать `next` или сменить язык (владелец 28.12.2026: перед загрузкой
 * спрашивать). `null`: движок не меняется, качать нечего. Скачана ли она, проверяет экран.
 */
export function specOfPlan(plan: Plan, current: Speech): SpeechModelSpec | null {
  if (plan.kind === 'manual') return plan.spec;
  if (plan.kind !== 'variant' && plan.kind !== 'reset') return null;
  const spec = modelOf(plan.variant, current.model);
  return spec.provider === current.provider && spec.model === current.model ? null : spec;
}

/**
 * Можно ли предложить «Удалить» у скачанной модели (разбор штаба 04.12): она не распознаёт сейчас,
 * не ждёт загрузки (`shown`), не рекомендована. Не удаляются те, что SpeechKeeper сразу скачал бы
 * снова: Whisper tiny, пока она определитель языка, и TinyASR, пока она пишет черновик.
 * Во время записи не удаляется ничего. Скачана ли модель, проверяет экран.
 */
export function deletable(id: ModelId, spec: SpeechModelSpec, ctx: { current: Speech; shown: Speech; recording: boolean; recommended: ModelId }): boolean {
  if (ctx.recording) return false;
  const same = (s: Speech) => s.provider === spec.provider && s.model === spec.model;
  if (same(ctx.current) || same(ctx.shown)) return false;
  if (id === ctx.recommended) return false;
  const both = [ctx.current, ctx.shown];
  if (id === 'tinyasr' && both.some((s) => wantsDraft(s.provider, s.language))) return false;
  if (spec.model === GUARD_SPEC.model && spec.provider === GUARD_SPEC.provider && both.some((s) => wantsGuard(s.provider, s.model, s.language))) return false;
  return true;
}

/**
 * Выбор в «Модели распознавания». Выбирается любая: GigaAM при другом языке встреч ставит «Русский»
 * (других она не понимает), карточка говорит об этом до нажатия; остальные язык не трогают.
 */
export function planModel(choice: 'auto' | ModelId, shown: Speech): Plan {
  const language = shown.language ?? OTHER_DEFAULT_CODE;
  if (choice === 'auto') return variantPlan(autoVariant(language), language);
  if (choice === 'gigaam') return variantPlan('ru', language);
  if (choice === 'whisper-turbo') return variantPlan(turboVariant(language), language);
  const spec = specOf(choice, shown.provider, shown.model);
  if (shown.provider === spec.provider && shown.model === spec.model) return { kind: 'nothing' };
  return { kind: 'manual', spec };
}

// ─── Вид раздела «Модель распознавания» (чистка настроек 04.12.2026) ───

/**
 * Точность и скорость для карточек и строк, 1-3. Не замер, а порядок между моделями, тот же, что в
 * описаниях (model*About): замеры 29.11 дали Turbo 7,6 % ошибок, GigaAM 8,5 %, Parakeet 11,8 %;
 * час записи GigaAM распознаёт за 3 минуты, Turbo за 5. TinyASR (30.12): русский подкаст 10,7 % против 8,6 у GigaAM.
 */
export interface ModelScale {
  accuracy: 1 | 2 | 3;
  speed: 1 | 2 | 3;
}
export const MODEL_SCALE: Record<ModelId, ModelScale> = {
  gigaam: { accuracy: 3, speed: 3 },
  'whisper-turbo': { accuracy: 3, speed: 2 },
  tinyasr: { accuracy: 2, speed: 3 },
  parakeet: { accuracy: 2, speed: 3 },
  'whisper-large': { accuracy: 3, speed: 1 },
  'whisper-medium': { accuracy: 2, speed: 1 },
  'whisper-small': { accuracy: 2, speed: 2 },
  'whisper-base': { accuracy: 1, speed: 3 },
  'whisper-tiny': { accuracy: 1, speed: 3 },
};

/** Все модели списка: основные, дальше остальные. Он же закрытый список статистики (stats.ts). */
export const ALL_MODELS: readonly ModelId[] = [...MAIN_MODELS, ...OTHER_MODELS];

/**
 * Раскрыты ли «Другие модели». `toggled`: человек нажал сам (состояние экрана), `null`: ещё нет;
 * тогда список открыт, только если стоит модель из него, иначе выбранной не видно.
 */
export function othersOpen(selected: ModelId | null, toggled: boolean | null): boolean {
  return toggled ?? (selected !== null && OTHER_MODELS.includes(selected));
}

/**
 * Числа на карточках главных моделей: сколько слов из ста распознано верно, 100 минус WER на одних и
 * тех же открытых записях (docs/case/metrics.md, «Карточки моделей»): русский подкаст и английское
 * чтение. Оба языка на карточке всегда: ими модели и различаются (владелец 31.12.2026: «9 % непонятно,
 * с Whisper почти одинаково»). `en: null`: английского модель не понимает.
 */
type FigureKind = Exclude<LangKind, 'other'>;
type MainModelId = 'gigaam' | 'whisper-turbo' | 'tinyasr';
const ERRORS: Record<MainModelId | 'parakeet', { ru: number; en: number | null }> = {
  gigaam: { ru: 8.6, en: null },
  'whisper-turbo': { ru: 10.47, en: 14.8 },
  tinyasr: { ru: 10.67, en: 18.1 },
  // Не на карточке, только в окне смены: с неё переходят те, кто ставил Shade давно
  parakeet: { ru: 11.1, en: 28.3 },
};
/**
 * Минуты на час звука на Mac с M4 при «Распознать заново» (docs/case/metrics.md, «Карточки моделей»).
 * На двух языках Whisper выбирает язык для каждой фразы, и это вдвое дольше.
 */
const HOUR_MINUTES: Record<MainModelId, Record<FigureKind, number>> = {
  gigaam: { ru: 3, en: 3, 'ru-en': 3 },
  'whisper-turbo': { ru: 5, en: 5, 'ru-en': 10 },
  tinyasr: { ru: 2, en: 2, 'ru-en': 2 },
};

export interface ModelFigures {
  /** Верных слов из ста в русской и английской речи; `en: null`: не понимает. */
  right: { ru: number; en: number | null };
  /** За сколько минут распознаёт час записи при этом языке встреч. */
  hourMinutes: number;
  /** В чём она лучшая из трёх главных: это и отмечено на карточке, остальное ровным цветом. */
  best: 'ru' | 'en' | 'hour' | null;
}

/** Что показать на карточке при этом языке встреч; на других языках замеров нет, и чисел нет. */
export function modelFigures(id: ModelId, language: string, recommended: ModelId): ModelFigures | null {
  if (id !== 'gigaam' && id !== 'whisper-turbo' && id !== 'tinyasr') return null;
  const own = langKind(language);
  // Язык не задан, а человек русский (совет GigaAM): числа для русского
  const kind = own === 'other' && recommended === 'gigaam' ? 'ru' : own;
  if (kind === 'other') return null;
  return { right: rightOf(id), hourMinutes: HOUR_MINUTES[id][kind], best: bestAt(id, kind) };
}

/** Проценты на русском у трёх моделей почти равны, и без отметки TinyASR выглядела лучшей (владелец 31.12.2026). */
function bestAt(id: MainModelId, kind: FigureKind): ModelFigures['best'] {
  const wins = (value: (m: MainModelId) => number) => MAIN_MODELS.every((m) => m === id || value(id) < value(m as MainModelId));
  if (wins((m) => ERRORS[m].ru)) return 'ru';
  if (wins((m) => ERRORS[m].en ?? 100)) return 'en';
  return wins((m) => HOUR_MINUTES[m][kind]) ? 'hour' : null;
}

function rightOf(id: keyof typeof ERRORS): ModelFigures['right'] {
  const { ru, en } = ERRORS[id];
  return { ru: Math.round(100 - ru), en: en === null ? null : Math.round(100 - en) };
}

/** Строка окна смены модели «сейчас → станет»; `better`: чьё значение лучше, `null`: поровну или не сравнить. */
export type SwitchRow =
  | { kind: 'ru' | 'en'; now: number | null; next: number | null; better: 'now' | 'next' | null }
  | { kind: 'hour'; now: number; next: number; better: 'now' | 'next' | null }
  | { kind: 'language'; now: string; next: string; better: null };

/**
 * Что изменится, если перейти с модели `from` на `to` (владелец 31.12.2026: в окне было «что попало»).
 * Только то, что измерено у обеих на одних записях; язык встреч - если сменится. Новый язык встреч не
 * русский и не английский - чисел нет: они были бы не про эти встречи.
 */
export function switchRows(from: ModelId | null, to: ModelId, language: { now: string; next: string }): SwitchRow[] {
  const rows: SwitchRow[] = [];
  const add = (kind: 'ru' | 'en' | 'hour', now: number | null, next: number | null, more: boolean) => {
    const [a, b] = [now ?? -1, next ?? -1];
    rows.push({ kind, now, next, better: a === b ? null : a > b === more ? 'now' : 'next' } as SwitchRow);
  };
  const measured = (id: ModelId | null): id is keyof typeof ERRORS => id !== null && id in ERRORS;
  const about = langKind(language.next) !== 'other' || language.next === OTHER_DEFAULT_CODE;
  if (about && measured(from) && measured(to)) {
    const [a, b] = [rightOf(from), rightOf(to)];
    add('ru', a.ru, b.ru, true);
    add('en', a.en, b.en, true);
    const [k, l] = [langKind(language.now), langKind(language.next)];
    if (from !== 'parakeet' && to !== 'parakeet' && k !== 'other' && l !== 'other') add('hour', HOUR_MINUTES[from][k], HOUR_MINUTES[to][l], false);
  }
  if (language.now !== language.next) rows.push({ kind: 'language', now: language.now, next: language.next, better: null });
  return rows;
}

/** Строка «что лучше и почему» над карточками: по рекомендованной модели и языку встреч. */
export type BestReason = 'ru' | 'mostly-ru' | 'en' | 'ru-en' | 'any';
export function bestReason(language: string, recommended: ModelId): BestReason {
  const kind = langKind(language);
  if (recommended === 'gigaam') return kind === 'ru-en' ? 'mostly-ru' : 'ru';
  return kind === 'en' || kind === 'ru-en' ? kind : 'any';
}

/** Справа в строке модели одно: размер нескачанной, ход загрузки, «Удалить» ненужной или ничего. */
export type ModelSide = { kind: 'none' } | { kind: 'size'; mb: number } | { kind: 'progress'; percent: number } | { kind: 'delete' };

export function modelSide(o: {
  /** Выбрана: её ход загрузки и ошибки под описанием, справа пусто. */
  selected: boolean;
  /** Проверено, скачана ли. Пока не проверено, размер не показываем. */
  checked: boolean;
  ready: boolean;
  /** Качается сейчас (её ждёт «Авто» или ручной выбор). */
  active: boolean;
  percent: number;
  /** deletable(): не распознаёт, не ждёт загрузки, не рекомендована, не идёт запись. */
  canDelete: boolean;
  mb: number;
}): ModelSide {
  if (o.selected) return { kind: 'none' };
  // Скачана главнее «качается»: признак загрузки остаётся до перезапуска, и на карточке висело «100 %» (владелец 30.12.2026)
  if (o.ready) return o.canDelete ? { kind: 'delete' } : { kind: 'none' };
  if (o.active) return { kind: 'progress', percent: Math.max(0, Math.min(100, Math.round(o.percent))) };
  if (!o.checked) return { kind: 'none' };
  return { kind: 'size', mb: o.mb };
}
