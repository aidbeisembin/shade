// Название встречи по сути разговора: чистая часть (без Tauri, без интерфейса), один файл
// на всё, что решает «годится ли ответ модели»: запрос, чистка, отказ от пустого, общего,
// длинного и многострочного ответа, язык. Тесты: meeting-title.test.ts. Решения, кому и когда
// можно отправлять текст, лежат в title-service.ts; тексты запроса и образцы отбраковки
// (русские слова) в meeting-title-text.ts.
//
// Правило отказа одно: если ответ не годится, название встречи не меняется (остаётся
// дата), а причина идёт в журнал. Подбирать «почти подходящее» не пытаемся.

import {
  DATE_WORD_RE,
  DEFAULT_TITLE_RE,
  FUNCTION_WORDS,
  GENERIC_STEMS,
  LABEL_RE,
  LEADING_GENRE_RE,
  MAX_TITLE_CHARS,
  MAX_TITLE_WORDS_IN_NAME,
  MIN_TITLE_WORDS_IN_NAME,
  MONEY_RE,
  PROMPTS,
  REFUSAL_RE,
  type TitleLang,
} from './meeting-title-text';

export type { TitleLang } from './meeting-title-text';
export { MAX_TITLE_CHARS } from './meeting-title-text';

/** Сколько знаков расшифровки уходит в запрос: вместе с итогами влезает в окно маленькой встроенной модели. */
export const PROMPT_TEXT_CHARS = 2000;
/** Сколько знаков итогов уходит в запрос: начало итогов, там суть. */
export const PROMPT_SUMMARY_CHARS = 1500;

// --- название по умолчанию ----------------------------------------------------

/** Название придумало приложение при записи («Meeting 16_11_26_15_02_11», «Встреча 16 ноября, 15:02»). */
export function isDefaultTitle(title: string | null | undefined): boolean {
  const raw = (title ?? '').trim();
  return raw.length > 0 && raw.length <= 48 && DEFAULT_TITLE_RE.test(raw);
}

// --- язык встречи ---------------------------------------------------------------

const LETTERS = /\p{L}/gu;
const CYRILLIC = /\p{Script=Cyrillic}/gu;
const LATIN = /\p{Script=Latin}/gu;

const count = (text: string, re: RegExp) => text.match(re)?.length ?? 0;

/** Язык разговора по буквам расшифровки; если букв мало или поровну, запасной (язык интерфейса). */
export function detectMeetingLang(text: string, fallback: TitleLang): TitleLang {
  const letters = count(text, LETTERS);
  if (letters < 20) return fallback;
  const cyr = count(text, CYRILLIC);
  const lat = count(text, LATIN);
  if (cyr >= letters * 0.5) return 'ru';
  if (lat >= letters * 0.5) return 'en';
  return fallback;
}

// --- запрос ------------------------------------------------------------------------

/** Фрагменты расшифровки для запроса: начало, середина, конец, чтобы тема не терялась на длинной встрече. */
export function sampleTranscript(texts: string[], maxChars = PROMPT_TEXT_CHARS): string {
  const all = texts.map((x) => x.trim()).filter(Boolean).join(' ');
  if (all.length <= maxChars) return all;
  const part = Math.floor((maxChars - 10) / 3);
  const chunk = (from: number) => {
    // границы по пробелу: слово пополам не режем
    let start = from;
    if (start > 0) {
      const space = all.indexOf(' ', start);
      if (space !== -1) start = space + 1;
    }
    let end = Math.min(all.length, start + part);
    if (end < all.length) {
      const space = all.lastIndexOf(' ', end);
      if (space > start) end = space;
    }
    return all.slice(start, end).trim();
  };
  return [chunk(0), chunk(Math.floor(all.length / 2 - part / 2)), chunk(all.length - part)].join(' … ');
}

export interface TitlePrompt {
  system: string;
  user: string;
}

/** Начало итогов для запроса: без разметки Markdown, по границе слова. */
export function summaryExcerpt(summary: string | null | undefined, maxChars = PROMPT_SUMMARY_CHARS): string {
  const text = (summary ?? '')
    .replace(/^[\s#>*\-•]+/gmu, '')
    .replace(/[*_`]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (text.length <= maxChars) return text;
  const cut = text.lastIndexOf(' ', maxChars);
  return text.slice(0, cut > 0 ? cut : maxChars).trim();
}

/** Запрос на языке итогов: требования к названию, начало итогов и фрагменты расшифровки. again: вторая попытка. */
export function buildTitlePrompt(sample: string, lang: TitleLang, summary = '', again = false): TitlePrompt {
  const p = PROMPTS[lang];
  const brief = summary.trim();
  return {
    system: p.system,
    user: [
      ...p.rules,
      ...(brief ? ['', p.summaryLabel, '<<<', brief, '>>>'] : []),
      '',
      p.transcriptLabel,
      '<<<',
      sample.trim(),
      '>>>',
      '',
      ...(again ? [p.retry] : []),
      p.answerLabel,
    ].join('\n'),
  };
}

// --- ответ модели ------------------------------------------------------------------

export type TitleReject = 'empty' | 'multiline' | 'refusal' | 'too-short' | 'too-long' | 'genre' | 'generic' | 'wrong-language' | 'money' | 'date';

export type TitleCheck = { ok: true; title: string } | { ok: false; reason: TitleReject };

const QUOTES = /[«»"“”„‟″]/gu;
const EDGE_QUOTES = /^['‘’`]+|['‘’`]+$/gu;
const TRAILING_PUNCT = /[\s.,;:!?…–—\-]+$/u;
// Разметка списка и заголовка перед названием: «# », «- », «1. », «2) ». Цифры названия («2025 …») остаются.
const LEADING_MARKS = /^(?:[\s#>*\-–—•]+|\d{1,2}[.)]\s+)+/u;
const THINK = /<think>[\s\S]*?<\/think>/giu;

function wordsOf(text: string): string[] {
  return text.split(/\s+/).filter(Boolean);
}

const norm = (w: string) => w.toLowerCase().replace(/\u0451/g, String.fromCharCode(0x435)).replace(/[^\p{L}\p{N}]/gu, '');

/** Название ничего не говорит: все слова общие или служебные («Обсуждение», «Встреча по вопросам»). */
export function isGenericTitle(title: string, lang: TitleLang): boolean {
  const words = wordsOf(title).map(norm).filter(Boolean);
  if (words.length === 0) return true;
  const stems = GENERIC_STEMS[lang];
  const functional = FUNCTION_WORDS[lang];
  return words.every((w) => functional.includes(w) || stems.some((s) => w.startsWith(s)));
}

/**
 * Название говорит только, когда была встреча: «25 декабря 2026», «Дата встречи 25 декабря», «Запись от
 * 25 декабря». Дата внутри названия по сути («Релиз 25 декабря») сюда не попадает: там есть своё слово.
 */
export function isDateTitle(title: string | null | undefined): boolean {
  const words = (title ?? '').split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  if (!words.some((w) => DATE_WORD_RE.test(w))) return false;
  return words.every((w) => DATE_WORD_RE.test(w) || isGenericTitle(w, 'ru') || isGenericTitle(w, 'en'));
}

/** Название на языке встречи: русское с хотя бы одним русским словом, английское без кириллицы. */
function inLanguage(title: string, lang: TitleLang): boolean {
  const cyr = count(title, CYRILLIC);
  if (lang === 'en') return cyr === 0;
  const letters = count(title, LETTERS);
  return cyr >= 2 && cyr >= letters / 3;
}

/**
 * Ответ модели → название или причина отказа (задача 10.12.2026: мусор не чиним, остаётся дата).
 * Порядок: размышления <think> убираются; больше одной непустой строки - отказ; метки, разметка,
 * кавычки и точка в конце убираются; хвостовые предлоги тоже; заглавная буква. Отказ: пусто,
 * «не могу», меньше 3 или больше 6 слов, длиннее 48 знаков, начинается с «Встреча», «Созвон»,
 * «Обсуждение», только дата, общее, не на языке итогов, с суммой денег. Имена людей по ответу не распознать:
 * их держит запрос.
 */
export function checkTitleAnswer(raw: string | null | undefined, lang: TitleLang): TitleCheck {
  const withoutThink = (raw ?? '').replace(THINK, ' ');
  const lines = withoutThink
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return { ok: false, reason: 'empty' };
  if (lines.length > 1) return { ok: false, reason: 'multiline' };

  let text = lines[0].replace(LEADING_MARKS, '').replace(LABEL_RE, '');
  if (REFUSAL_RE.test(text)) return { ok: false, reason: 'refusal' };
  text = text
    .replace(QUOTES, '')
    .replace(/[*_`~]+/g, '')
    .replace(EDGE_QUOTES, '')
    .replace(/\s+/g, ' ')
    .replace(TRAILING_PUNCT, '')
    .trim();
  if (!text) return { ok: false, reason: 'empty' };
  if (MONEY_RE.test(text)) return { ok: false, reason: 'money' };

  const words = wordsOf(text);
  const functional = FUNCTION_WORDS[lang];
  while (words.length > 0 && functional.includes(norm(words[words.length - 1]))) words.pop();
  if (words.length > 0) words[words.length - 1] = words[words.length - 1].replace(TRAILING_PUNCT, '');
  const title = words.filter(Boolean).join(' ');
  const wordCount = wordsOf(title).length;

  if (wordCount > MAX_TITLE_WORDS_IN_NAME || title.length > MAX_TITLE_CHARS) return { ok: false, reason: 'too-long' };
  if (wordCount < MIN_TITLE_WORDS_IN_NAME) return { ok: false, reason: 'too-short' };
  if (isDateTitle(title)) return { ok: false, reason: 'date' };
  if (LEADING_GENRE_RE.test(title)) return { ok: false, reason: 'genre' };
  if (isGenericTitle(title, lang)) return { ok: false, reason: 'generic' };
  if (!inLanguage(title, lang)) return { ok: false, reason: 'wrong-language' };
  return { ok: true, title: title.charAt(0).toUpperCase() + title.slice(1) };
}

// --- кому положено название --------------------------------------------------------

export interface TitleFacts {
  title: string;
  /** Текст готовых итогов (Markdown) или null: итогов нет. */
  summary: string | null;
  /** Сколько слов в расшифровке: задано - итоги не нужны, хватит текста (после записи). */
  words?: number;
}

export type Ineligible = 'not-default' | 'no-summary' | 'little-text';

/** Меньше слов - проба микрофона, темы из неё не выйдет. */
export const MIN_WORDS_FOR_TITLE = 20;

/**
 * Автоматике положено только название по умолчанию (дата): у встречи с готовыми итогами или, сразу
 * после записи, с текстом от MIN_WORDS_FOR_TITLE слов (владелец 29.12.2026).
 * Название по содержанию («Обновить итоги», второй проход) не перезаписывается: оно уже не дата.
 * «25 декабря 2026» от модели (до 25.12.2026 проходило) - тоже дата. Своё название человека бережёт пометка manual.
 */
export function ineligibleReason(f: TitleFacts): Ineligible | null {
  if (!isDefaultTitle(f.title) && !isDateTitle(f.title)) return 'not-default';
  if ((f.summary ?? '').trim()) return null;
  if (f.words === undefined) return 'no-summary';
  if (f.words < MIN_WORDS_FOR_TITLE) return 'little-text';
  return null;
}
