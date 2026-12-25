// Тексты для названия встречи, которые не интерфейс: запрос к модели на языке встречи и образцы,
// по которым ответ отбраковывается. Язык здесь определяется языком РАЗГОВОРА, а не языком
// интерфейса, поэтому в словарь strings.ts (он по языку интерфейса) это не кладётся.
// Логика (сборка запроса, чистка ответа, решения) в meeting-title.ts, без кириллицы.
// Исключение для стража языка: scripts/check-i18n.mjs, docs/case/decisions.md.

export type TitleLang = 'ru' | 'en';

/**
 * Сколько слов в названии: от MIN до MAX. История: 2-6 слов (16.11), 2-3 слова (17.11, вдвое короче),
 * 2-6 значимых слов и до 48 знаков (задача 10.12.2026; с 18.12 от двух: «Подготовка релиза» тоже различима: название по итогам, встречи различимы в списке).
 */
export const MIN_TITLE_WORDS_IN_NAME = 2;
export const MAX_TITLE_WORDS_IN_NAME = 6;
/** Не длиннее этого (знаков); длиннее - отказ, а не обрезка: обрезанное название теряет смысл. */
export const MAX_TITLE_CHARS = 48;

export interface TitlePromptText {
  system: string;
  /** Начало запроса до расшифровки: требования к названию. */
  rules: string[];
  /** Подпись перед итогами встречи. */
  summaryLabel: string;
  /** Подпись перед расшифровкой и после неё. */
  transcriptLabel: string;
  answerLabel: string;
  /** Вторая попытка: первый ответ не подошёл (дата, жанр, одно слово, слишком длинно). */
  retry: string;
}

export const PROMPTS: Record<TitleLang, TitlePromptText> = {
  ru: {
    system: 'Ты придумываешь короткие названия для записей рабочих разговоров. Отвечаешь только названием, одной строкой, без пояснений.',
    rules: [
      'Придумай название встречи по её итогам и фрагментам расшифровки ниже.',
      'Требования:',
      '- от 2 до 6 слов, не больше 48 знаков, по-русски;',
      '- назови суть разговора, а не жанр; не начинай со слов «Встреча», «Созвон», «Обсуждение»;',
      '- без кавычек, без точки в конце, с заглавной буквы;',
      '- не называй людей по именам и не пиши суммы и цифры денег;',
      '- не пиши дату, день недели и время встречи: они уже есть рядом с названием;',
      '- ответ: только название, одной строкой.',
      'Образец формы (не копируй): Сроки релиза мобильного приложения',
    ],
    summaryLabel: 'Итоги встречи:',
    transcriptLabel: 'Расшифровка (фрагменты):',
    answerLabel: 'Название:',
    retry: 'Прошлый ответ не подошёл. Назови главную тему разговора: от 2 до 6 слов, без даты, без слов «Встреча», «Созвон», «Обсуждение».',
  },
  en: {
    system: 'You write short titles for recordings of work conversations. Reply with the title only, one line, no explanations.',
    rules: [
      'Write a title for the meeting from its summary and the transcript excerpts below.',
      'Requirements:',
      '- 2 to 6 words, at most 48 characters, in English;',
      '- name what the conversation was about, not the genre; do not start with "Meeting", "Call" or "Discussion";',
      '- no quotation marks, no full stop at the end, start with a capital letter;',
      '- do not use people\'s names and do not write sums or amounts of money;',
      '- do not write the date, weekday or time of the meeting: they are shown next to the title;',
      '- reply with the title only, one line.',
      'Example of the form (do not copy it): Mobile app release dates',
    ],
    summaryLabel: 'Meeting summary:',
    transcriptLabel: 'Transcript (excerpts):',
    answerLabel: 'Title:',
    retry: 'The previous answer did not fit. Name the main topic of the conversation: 2 to 6 words, no date, no "Meeting", "Call" or "Discussion".',
  },
};

// --- название по умолчанию --------------------------------------------------

// Полные и короткие (как показывает displayTitle: «10 дек», «2 нояб», с точкой и без)
const RU_MONTHS = 'января|февраля|марта|апреля|мая|июня|июля|августа|сентября|октября|ноября|декабря|янв|февр?|мар|апр|июн|июл|авг|сент?|окт|нояб?|дек';
const EN_MONTHS = 'jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?';
const CLOCK = String.raw`\d{1,2}:\d{2}(?:\s?[ap]m)?`;
const DATE = String.raw`(?:\d{1,2}\s+(?:${RU_MONTHS}|${EN_MONTHS})\.?|(?:${EN_MONTHS})\.?\s+\d{1,2}(?:st|nd|rd|th)?|\d{1,2}[./]\d{1,2}[./]\d{2,4})`;

/**
 * Название по умолчанию: «Meeting 16_11_26_15_02_11» (его даёт запись), «Встреча 10 дек, 14:30»,
 * «Meeting, Dec 10, 2:30 PM», «Встреча 16 ноября, 15:02», «Meeting on November 16, 3:02 PM»,
 * «Встреча 16.11.2026». Своё название человека с этим не совпадёт: после слова «Встреча» или
 * «Meeting» допустима только дата и время.
 */
export const DEFAULT_TITLE_RE = new RegExp(
  String.raw`^(?:meeting[ _]\d{2}_\d{2}_\d{2}_\d{2}_\d{2}_\d{2}|(?:встреча|meeting),?(?:\s+(?:от|on|of))?\s+${DATE}(?:,?\s+\d{4})?(?:,?\s+(?:в\s+|at\s+)?${CLOCK})?)$`,
  'iu',
);

/**
 * Слова, из которых состоит дата: месяц в любом падеже, день недели, «дата», «год», «утро», порядковое
 * окончание. Название только из них и цифр говорит, когда была встреча, а не о чём (isDateTitle).
 */
export const DATE_WORD_RE =
  /^(?:январ\p{L}*|феврал\p{L}*|март[а-я]?|апрел\p{L}*|ма[йяею]|июн[а-я]?|июл[а-я]?|август[а-я]?|сентябр\p{L}*|октябр\p{L}*|ноябр\p{L}*|декабр\p{L}*|янв|фев|мар|апр|авг|сент?|окт|нояб?|дек|понедельник\p{L}*|вторник\p{L}*|сред[ауы]|четверг\p{L}*|пятниц\p{L}*|суббот\p{L}*|воскресень\p{L}*|пн|вт|ср|чт|пт|сб|вс|дат[аыуе]|год[а-я]?|г|врем[а-я]+|утр[а-я]*|вечер[а-я]*|числ[а-я]*|jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?|mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|thu(?:rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?|dated?|year|time|am|pm|\d+(?:st|nd|rd|th)?)$/iu;

/** Название начинается с жанра (задача 10.12.2026): «Встреча по…», «Созвон с…», «Обсуждение…», “Meeting…”. Отказ. */
export const LEADING_GENRE_RE = /^(?:встреч|созвон|обсужден|meeting|call\b|discussion)/iu;

// --- общее название ----------------------------------------------------------

/** Слова общих названий и служебные слова: название, где все слова отсюда, ничего не говорит. */
export const GENERIC_STEMS: Record<TitleLang, string[]> = {
  ru: [
    'встреч', 'обсужден', 'обсужда', 'вопрос', 'разговор', 'бесед', 'совещан', 'рабоч', 'общ', 'разн', 'запис', 'звон',
    'созвон', 'митинг', 'планерк', 'диалог', 'текущ', 'различн', 'основн', 'ключев', 'итог', 'заметк', 'переговор',
  ],
  en: [
    'meeting', 'discuss', 'convers', 'call', 'chat', 'sync', 'general', 'various', 'topic', 'issue', 'question', 'matter',
    'regular', 'weekly', 'daily', 'team', 'work', 'record', 'talk', 'notes', 'summary',
  ],
};

/** Предлоги и союзы: сами по себе названием не являются и в конце названия не остаются. */
export const FUNCTION_WORDS: Record<TitleLang, string[]> = {
  ru: ['и', 'а', 'но', 'по', 'на', 'в', 'во', 'с', 'со', 'к', 'ко', 'о', 'об', 'от', 'из', 'за', 'у', 'для', 'про', 'над', 'при', 'или', 'как', 'что', 'это', 'не', 'тема', 'темы', 'теме', 'тему', 'темам'],
  en: ['and', 'or', 'the', 'a', 'an', 'of', 'on', 'in', 'for', 'to', 'with', 'about', 'by', 'at', 'from', 'as', 'is'],
};

/** Ответ «не могу» вместо названия. */
export const REFUSAL_RE =
  /^(?:извините|прошу прощения|к сожалению|не могу|я не могу|как (?:ии|языковая)|i['’]?m sorry|i am sorry|sorry|i cannot|i can['’]?t|as an ai|unable to)/iu;

/** Метка перед названием: «Название: …», «Title: …». */
export const LABEL_RE = /^(?:название|заголовок|тема|title|topic|subject)\s*[:\-–—]\s*/iu;

/** Сумма денег: цифры рядом со знаком валюты или словом. Такое название отбраковывается. */
export const MONEY_RE =
  /(?:\d[\d\s.,]*\s?(?:₽|\$|€|£|руб|р\.|тыс|млн|млрд|usd|eur|rub|dollar|euro|k\b)|(?:₽|\$|€|£)\s?\d)/iu;
