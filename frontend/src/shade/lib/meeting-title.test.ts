// Название встречи: запрос, чистка ответа модели, отказ от пустого, общего, длинного и многострочного
// (задача 10.12.2026: 2-6 слов с 18.12, до 48 знаков, мусор не чиним).
// Запуск: bun test src/shade (pnpm test).
import { describe, expect, test } from 'bun:test';
import {
  buildTitlePrompt,
  checkTitleAnswer,
  detectMeetingLang,
  ineligibleReason,
  isDefaultTitle,
  isGenericTitle,
  MAX_TITLE_CHARS,
  PROMPT_SUMMARY_CHARS,
  PROMPT_TEXT_CHARS,
  sampleTranscript,
  summaryExcerpt,
} from './meeting-title';

const ok = (raw: string, lang: 'ru' | 'en' = 'ru') => {
  const r = checkTitleAnswer(raw, lang);
  return r.ok ? r.title : `×${r.reason}`;
};

describe('название по умолчанию', () => {
  test('все виды, которые даёт приложение', () => {
    for (const t of [
      'Meeting 16_11_26_15_02_11',
      'Meeting_16_11_26_15_02_11',
      'Встреча 16 ноября, 15:02',
      'Встреча 3 ноября, 11:37',
      'Встреча 16 ноября 2025, 15:02',
      'Встреча 16.11.2026',
      'Meeting on November 16, 3:02 PM',
      'Meeting on November 16, 15:02',
      'Meeting on Nov 3, 11:37',
      // короткий вид с 10.12.2026 (displayTitle): человек мог сохранить его как есть
      'Встреча 10 дек, 14:30',
      'Встреча 2 нояб, 21:34',
      'Встреча 10 дек. 2025, 14:30',
      'Встреча 9 мая, 09:05',
      'Meeting, Dec 10, 2:30 PM',
      'Meeting, Dec 10, 2025, 2:30 PM',
    ]) {
      expect(isDefaultTitle(t)).toBe(true);
    }
  });
  test('своё название, пустое и похожее не считаются', () => {
    for (const t of [
      '',
      null,
      undefined,
      'Бюджет на четвёртый квартал',
      'Встреча с подрядчиком «Тихая гавань»',
      'Встреча 2',
      'Встреча в 15:00 с Иваном',
      'Meeting with Acme',
      'Weekly product sync',
      'Meeting 16_11_26',
    ]) {
      expect(isDefaultTitle(t)).toBe(false);
    }
  });
});

describe('язык встречи', () => {
  test('по буквам расшифровки', () => {
    expect(detectMeetingLang('Давайте обсудим сроки релиза мобильного приложения и бюджет', 'en')).toBe('ru');
    expect(detectMeetingLang('Let us talk about the release schedule and the budget today', 'ru')).toBe('en');
  });
  test('русский текст с английскими терминами остаётся русским', () => {
    expect(detectMeetingLang('Нужно сделать PR в Figma и проверить API до пятницы, потом синк по Jira', 'en')).toBe('ru');
  });
  test('мало букв: язык интерфейса', () => {
    expect(detectMeetingLang('да ok', 'en')).toBe('en');
    expect(detectMeetingLang('', 'ru')).toBe('ru');
  });
});

describe('запрос', () => {
  test('русский: условия названия на месте', () => {
    const p = buildTitlePrompt('Обсуждаем бюджет', 'ru');
    expect(p.user).toContain('от 2 до 6 слов, не больше 48 знаков');
    expect(p.user).toContain('не начинай со слов «Встреча», «Созвон», «Обсуждение»');
    expect(p.user).toContain('без кавычек');
    expect(p.user).toContain('без точки');
    expect(p.user).toContain('не называй людей по именам');
    expect(p.user).toContain('Обсуждаем бюджет');
  });
  test('английский запрос просит английское название', () => {
    const p = buildTitlePrompt('We discuss the budget', 'en');
    expect(p.user).toContain('2 to 6 words, at most 48 characters, in English');
    expect(p.user).toContain('do not start with "Meeting", "Call" or "Discussion"');
    expect(p.user).toContain('do not use people');
    expect(p.user).not.toMatch(/[Ѐ-ӿ]/);
  });
  test('итоги идут в запрос перед расшифровкой; без итогов их подписи нет', () => {
    const p = buildTitlePrompt('Обсуждаем бюджет', 'ru', 'Решили перенести релиз на март');
    expect(p.user).toContain('Итоги встречи:');
    expect(p.user.indexOf('Решили перенести релиз')).toBeLessThan(p.user.indexOf('Обсуждаем бюджет'));
    expect(buildTitlePrompt('Обсуждаем бюджет', 'ru').user).not.toContain('Итоги встречи:');
  });
  test('итоги в запросе: без разметки, начало, по границе слова', () => {
    expect(summaryExcerpt('## Решения\n- **Релиз** в марте\n- Бюджет `Q1`')).toBe('Решения Релиз в марте Бюджет Q1');
    const long = Array.from({ length: 1000 }, (_, i) => `пункт${i}`).join(' ');
    const e = summaryExcerpt(long);
    expect(e.length).toBeLessThanOrEqual(PROMPT_SUMMARY_CHARS);
    for (const w of e.split(' ')) expect(w).toMatch(/^пункт\d+$/);
    expect(summaryExcerpt(null)).toBe('');
  });
  test('короткий текст уходит целиком, длинный сокращается с границами по словам', () => {
    expect(sampleTranscript(['раз два', 'три'])).toBe('раз два три');
    const long = Array.from({ length: 3000 }, (_, i) => `слово${i}`);
    const s = sampleTranscript(long);
    expect(s.length).toBeLessThanOrEqual(PROMPT_TEXT_CHARS + 10);
    expect(s.split(' … ')).toHaveLength(3);
    // начало, середина и конец встречи; ни одно слово не разрезано
    expect(s.startsWith('слово0 ')).toBe(true);
    expect(s.endsWith('слово2999')).toBe(true);
    for (const w of s.split(/ … | /)) expect(w).toMatch(/^слово\d+$/);
  });
});

describe('ответ модели: чистка', () => {
  test('кавычки, точка в конце, заглавная буква', () => {
    expect(ok('«сроки релиза версии».')).toBe('Сроки релиза версии');
    expect(ok('"Бюджет на квартал."')).toBe('Бюджет на квартал');
    expect(ok('“Выбор подрядчика для склада”')).toBe('Выбор подрядчика для склада');
    expect(ok("'Планирование найма аналитиков'")).toBe('Планирование найма аналитиков');
  });
  test('метка и разметка', () => {
    expect(ok('Название: Бюджет на квартал')).toBe('Бюджет на квартал');
    expect(ok('**Бюджет на квартал**')).toBe('Бюджет на квартал');
    expect(ok('# Бюджет на квартал')).toBe('Бюджет на квартал');
    expect(ok('1. Бюджет на квартал')).toBe('Бюджет на квартал');
    expect(ok('<think>надо подумать\nещё строка</think>\nБюджет на квартал')).toBe('Бюджет на квартал');
  });
  test('цифры в начале названия остаются', () => {
    expect(ok('2025 roadmap for mobile', 'en')).toBe('2025 roadmap for mobile');
  });
  test('многоточие и восклицание в конце уходят', () => {
    expect(ok('Бюджет на квартал...')).toBe('Бюджет на квартал');
    expect(ok('Бюджет на квартал!')).toBe('Бюджет на квартал');
  });
  test('предлог в конце уходит; осталось одно слово - отказ', () => {
    expect(ok('Сроки релиза мобильного приложения для')).toBe('Сроки релиза мобильного приложения');
    expect(ok('Сроки релиза для')).toBe('Сроки релиза');
    expect(ok('Бюджет на')).toBe('×too-short');
  });
  test('английское название', () => {
    expect(ok('"release schedule for the mobile app."', 'en')).toBe('Release schedule for the mobile app');
    expect(ok('Title: Hiring plan for Q1', 'en')).toBe('Hiring plan for Q1');
  });
});

describe('ответ модели: 2-6 слов и до 48 знаков, длинное не режется', () => {
  test('ровно 2 и ровно 6 слов проходят', () => {
    expect(ok('Подготовка релиза')).toBe('Подготовка релиза');
    expect(ok('Бюджет на квартал')).toBe('Бюджет на квартал');
    expect(ok('Сроки релиза мобильного приложения для клиентов')).toBe('Сроки релиза мобильного приложения для клиентов');
  });
  test('7 слов: отказ, а не обрезка', () => {
    expect(ok('Сроки релиза мобильного приложения для клиентов осенью')).toBe('×too-long');
  });
  test('длиннее 48 знаков: отказ', () => {
    const r = 'Переаттестация производственно-технологического оборудования';
    expect(r.length).toBeGreaterThan(MAX_TITLE_CHARS);
    expect(ok(r)).toBe('×too-long');
    expect(MAX_TITLE_CHARS).toBe(48);
  });
  test('несколько строк: отказ', () => {
    expect(ok('Бюджет на квартал\n\nПочему так: потому что обсуждали деньги.')).toBe('×multiline');
    expect(ok('Бюджет на квартал\nСроки релиза приложения')).toBe('×multiline');
    expect(ok('```\nБюджет на квартал\n```')).toBe('×multiline');
  });
  test('одно слово: отказ', () => {
    expect(ok('Бюджет')).toBe('×too-short');
    expect(ok('Budget', 'en')).toBe('×too-short');
  });
});

describe('ответ модели: отказ, а не почти подходящее', () => {
  test('пустой', () => {
    for (const raw of ['', '   ', '\n\n', null, undefined, '""', '«»']) expect(ok(raw as string)).toBe('×empty');
  });
  test('жанр в начале: «Встреча», «Созвон», «Обсуждение» и английские', () => {
    expect(ok('Встреча по бюджету на квартал')).toBe('×genre');
    expect(ok('Созвон с подрядчиком по складу')).toBe('×genre');
    expect(ok('Обсуждение сроков мобильного релиза')).toBe('×genre');
    expect(ok('Meeting about the Q1 budget', 'en')).toBe('×genre');
    expect(ok('Call with the warehouse vendor', 'en')).toBe('×genre');
    expect(ok('Discussion of release dates', 'en')).toBe('×genre');
    // жанр не в начале и похожее слово допустимы
    expect(ok('Итоги встречи с подрядчиком')).toBe('Итоги встречи с подрядчиком');
    expect(ok('Callback API for payments', 'en')).toBe('Callback API for payments');
  });
  test('общие названия', () => {
    for (const raw of ['Обсуждение', 'Рабочая встреча', 'Общий разговор', 'Разное', 'Созвон по теме', 'Встреча', 'Разные рабочие вопросы', 'Общие текущие вопросы']) {
      expect(['×generic', '×too-short', '×genre']).toContain(ok(raw));
    }
    expect(ok('Weekly team sync', 'en')).toBe('×generic');
    expect(ok('Various work topics', 'en')).toBe('×generic');
    expect(isGenericTitle('Обсуждение бюджета на квартал', 'ru')).toBe(false);
  });
  test('«не могу» вместо названия', () => {
    expect(ok('Извините, я не могу придумать название')).toBe('×refusal');
    expect(ok("I'm sorry, I can't help with that", 'en')).toBe('×refusal');
  });
  test('сумма денег в названии', () => {
    expect(ok('Бюджет 500 тысяч рублей на квартал')).toBe('×money');
    expect(ok('Бюджет $5,000 на квартал')).toBe('×money');
    expect(ok('Budget of 10k for Q4', 'en')).toBe('×money');
    // цифра без денег допустима
    expect(ok('Релиз версии 2.3 и откат')).toBe('Релиз версии 2.3 и откат');
  });
  test('не на языке итогов', () => {
    expect(ok('Release schedule for mobile app', 'ru')).toBe('×wrong-language');
    expect(ok('Сроки релиза мобильного приложения', 'en')).toBe('×wrong-language');
    // английские термины внутри русского названия допустимы
    expect(ok('Релиз Figma API для клиентов')).toBe('Релиз Figma API для клиентов');
  });
});

describe('ответ модели: дата вместо сути - отказ', () => {
  // Модель берёт дату из шапки итогов. Такое название прошло бы и осталось навсегда: для Shade оно уже не дата по умолчанию
  test('только дата, день недели, время, «дата встречи», «запись от»', () => {
    for (const s of [
      '25 декабря 2026',
      '25 декабря 2026 года',
      '25 декабря, 14:30',
      'Дата: 25 декабря 2026',
      'Дата встречи 25 декабря',
      'Запись от 25 декабря',
      'Рабочая встреча 25 декабря',
      'Итоги встречи 25.12.2026',
      'Пятница, 25 декабря',
      'Декабрь 2026 года',
      '25.12.2026 в 14:30',
      '2026-12-25 15:02',
    ])
      expect({ s, r: checkTitleAnswer(s, 'ru') }).toEqual({ s, r: { ok: false, reason: 'date' } });
    for (const s of ['December 25, 2026', '25 December 2026', 'Friday, December 25', 'Dec 25, 2:30 PM', 'Notes from December 25', '2026-12-25 15:02'])
      expect({ s, r: checkTitleAnswer(s, 'en') }).toEqual({ s, r: { ok: false, reason: 'date' } });
  });
  test('дата внутри названия по сути остаётся', () => {
    for (const s of ['Релиз 25 декабря', 'Планы на 2027 год', 'Отпуск в мае', 'Бюджет на март'])
      expect(checkTitleAnswer(s, 'ru')).toEqual({ ok: true, title: s });
    for (const s of ['Release on December 25', 'March budget review']) expect(checkTitleAnswer(s, 'en')).toEqual({ ok: true, title: s });
  });
  test('запрос прямо запрещает дату', () => {
    expect(buildTitlePrompt('текст', 'ru').user).toContain('дат');
    expect(buildTitlePrompt('text', 'en').user).toMatch(/\bdates?\b/);
  });
});

describe('кому положено название', () => {
  const base = { title: 'Meeting 16_11_26_15_02_11', summary: '## Решения\n- Релиз в марте' };
  test('название-дата и готовые итоги', () => {
    expect(ineligibleReason(base)).toBeNull();
    expect(ineligibleReason({ ...base, title: 'Встреча 10 дек, 14:30' })).toBeNull();
  });
  test('итогов нет или они пустые: остаётся дата', () => {
    expect(ineligibleReason({ ...base, summary: null })).toBe('no-summary');
    expect(ineligibleReason({ ...base, summary: '  \n ' })).toBe('no-summary');
  });
  test('название-дата от модели (так было до 25.12.2026): ещё дата, следующие итоги его исправят', () => {
    for (const title of ['25 декабря 2026', 'Дата встречи 25 декабря', 'December 25, 2026']) expect(ineligibleReason({ title, summary: 'Итоги' })).toBeNull();
    expect(ineligibleReason({ title: 'Релиз 25 декабря', summary: 'Итоги' })).toBe('not-default');
  });
  test('название по содержанию или своё: не трогаем («Обновить итоги» его не перезаписывает)', () => {
    expect(ineligibleReason({ ...base, title: 'Сроки релиза мобильного приложения' })).toBe('not-default');
    expect(ineligibleReason({ ...base, title: 'Мой план' })).toBe('not-default');
  });
});
