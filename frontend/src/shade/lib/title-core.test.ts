// Названия встреч: таблица случаев (кто, когда и кому может отправлять текст; что при отказе).
// С 10.12.2026 название только вместе с готовыми итогами: after-summary (провайдер итогов, облако
// тоже) и backfill (проход по старым встречам, только локальная модель).
// Подставные зависимости: настоящие ядро и сеть не нужны. Запуск: bun test src/shade (pnpm test).
import { describe, expect, test } from 'bun:test';
import { createTitler, stillBusy, type ModelInfo, type SetResult, type TitleDeps, type TitleLog } from './title-core';

const RU_TEXT = Array.from({ length: 40 }, () => 'Давайте обсудим сроки релиза мобильного приложения и бюджет на следующий квартал').slice(0, 5);
const EN_TEXT = Array.from({ length: 5 }, () => 'Let us discuss the release schedule for the mobile app and the budget for next quarter');
const DEFAULT = 'Meeting 16_11_26_15_02_11';
const RU_SUMMARY = '## Решения\n- Релиз мобильного приложения переносится на март\n- Бюджет на квартал утверждён';
const EN_SUMMARY = '## Decisions\n- The mobile app release moves to March\n- The quarterly budget is approved';

interface Fake {
  id: string;
  title: string;
  texts: string[];
  summary: string | null;
  origin: 'manual' | 'auto' | null;
}

function world(opts: {
  meetings: Fake[];
  model?: ModelInfo;
  answers?: Array<string | Error>;
  summary?: string[];
  trashed?: string[];
  uiLang?: 'ru' | 'en';
}) {
  const meetings = new Map(opts.meetings.map((m) => [m.id, { ...m }]));
  const calls = { generate: [] as Array<{ system: string; user: string; allowCloud: boolean }>, setAuto: [] as Array<{ id: string; expected: string; title: string }>, load: [] as string[], announced: [] as string[], progress: [] as string[], failed: [] as string[], ready: [] as string[] };
  const logs: TitleLog[] = [];
  const answers = [...(opts.answers ?? [])];
  const summary = [...(opts.summary ?? [])];
  const deps: TitleDeps = {
    model: async () => opts.model ?? { configured: true, level: 'local', provider: 'builtin-ai' },
    load: async (id) => {
      calls.load.push(id);
      const m = meetings.get(id);
      return m ? { id, title: m.title, texts: m.texts, summary: m.summary } : null;
    },
    origin: async (id) => meetings.get(id)?.origin ?? null,
    generate: async (system, user, allowCloud) => {
      calls.generate.push({ system, user, allowCloud });
      const a = answers.length > 1 ? answers.shift()! : answers[0];
      if (a instanceof Error) throw a;
      return a ?? '';
    },
    setAuto: async (id, expected, title) => {
      calls.setAuto.push({ id, expected, title });
      const m = meetings.get(id);
      let r: SetResult = 'set';
      if (!m) r = 'missing';
      else if (m.origin === 'manual') r = 'manual';
      else if (m.title !== expected) r = 'changed';
      if (r === 'set' && m) {
        m.title = title;
        m.origin = 'auto';
      }
      return r;
    },
    summaryStatus: async () => (summary.length > 1 ? summary.shift()! : summary[0] ?? ''),
    trashed: (id) => (opts.trashed ?? []).includes(id),
    uiLang: () => opts.uiLang ?? 'ru',
    sleep: async () => undefined,
    log: (e) => logs.push(e),
    announce: (id) => calls.announced.push(id),
    progress: (id, on) => calls.progress.push(`${id}:${on ? 'on' : 'off'}`),
    summaryFailed: (id) => calls.failed.push(id),
    summaryReady: (id) => calls.ready.push(id),
  };
  return { titler: createTitler(deps), meetings, calls, logs };
}

const meeting = (over: Partial<Fake> = {}): Fake => ({ id: 'm1', title: DEFAULT, texts: RU_TEXT, summary: RU_SUMMARY, origin: null, ...over });
const skipped = (logs: TitleLog[]) => logs.filter((l) => l.event === 'skip').map((l) => (l.event === 'skip' ? l.reason : ''));

describe('название: модель не настроена', () => {
  test('нет провайдера или модели: остаётся дата, текст никуда не уходит, причина в журнале', async () => {
    const w = world({ meetings: [meeting()], model: { configured: false, level: 'unknown', provider: null } });
    const out = await w.titler.titleOne('m1', { mode: 'backfill' });
    expect(out).toEqual({ status: 'skipped', reason: 'no-model', detail: undefined });
    expect(w.calls.generate).toHaveLength(0);
    expect(w.calls.load).toHaveLength(0);
    expect(w.meetings.get('m1')!.title).toBe(DEFAULT);
    expect(skipped(w.logs)).toEqual(['no-model']);
  });
  test('ядро ответило «модель не настроена» (ключ пропал): то же самое', async () => {
    const w = world({ meetings: [meeting()], answers: [new Error('model-not-configured')] });
    const out = await w.titler.titleOne('m1', { mode: 'backfill' });
    expect(out.status === 'skipped' && out.reason).toBe('no-model');
    expect(w.meetings.get('m1')!.title).toBe(DEFAULT);
  });
});

describe('название: проход по старым встречам (локальная модель)', () => {
  test('нормальный ответ: название записано, список узнаёт, пометка не трогается интерфейсом', async () => {
    const w = world({ meetings: [meeting()], answers: ['«Релиз мобильного приложения».'] });
    const out = await w.titler.titleOne('m1', { mode: 'backfill' });
    expect(out).toEqual({ status: 'set', title: 'Релиз мобильного приложения' });
    expect(w.meetings.get('m1')!.title).toBe('Релиз мобильного приложения');
    expect(w.calls.setAuto).toEqual([{ id: 'm1', expected: DEFAULT, title: 'Релиз мобильного приложения' }]);
    expect(w.calls.announced).toEqual(['m1']);
    expect(w.calls.generate[0].allowCloud).toBe(false);
  });
  test('пустой ответ, общее название, отказ, не на языке: остаётся дата, тихо', async () => {
    for (const bad of ['', 'Обсуждение', 'Встреча по бюджету на квартал', 'Извините, не могу', 'Release schedule of mobile app', 'Бюджет', 'Сроки\nрелиза приложения']) {
      const w = world({ meetings: [meeting()], answers: [bad] });
      const out = await w.titler.titleOne('m1', { mode: 'backfill' });
      expect(out.status === 'skipped' && out.reason).toBe('bad-answer');
      expect(w.meetings.get('m1')!.title).toBe(DEFAULT);
      expect(w.calls.setAuto).toHaveLength(0);
      expect(w.calls.announced).toHaveLength(0);
    }
  });
  test('модель упала или молчит: остаётся дата, причина в журнале', async () => {
    const w = world({ meetings: [meeting()], answers: [new Error('timeout')] });
    const out = await w.titler.titleOne('m1', { mode: 'backfill' });
    expect(out).toEqual({ status: 'skipped', reason: 'error', detail: 'Error: timeout' });
    expect(w.meetings.get('m1')!.title).toBe(DEFAULT);
    expect(w.logs.some((l) => l.event === 'skip' && l.reason === 'error')).toBe(true);
  });
  test('длинный ответ (больше 6 слов или 48 знаков): отказ, остаётся дата, а не обрезок', async () => {
    const w = world({ meetings: [meeting()], answers: ['Сроки релиза мобильного приложения для клиентов и подрядчиков осенью следующего года'] });
    const out = await w.titler.titleOne('m1', { mode: 'backfill' });
    expect(out).toEqual({ status: 'skipped', reason: 'bad-answer', detail: 'too-long' });
    expect(w.meetings.get('m1')!.title).toBe(DEFAULT);
  });
  test('первый ответ - дата, второй по сути: название записано, экран ждёт одной полосой', async () => {
    const w = world({ meetings: [meeting()], answers: ['25 декабря 2026', 'Релиз мобильного приложения'] });
    const out = await w.titler.titleOne('m1', { mode: 'backfill' });
    expect(out).toEqual({ status: 'set', title: 'Релиз мобильного приложения' });
    expect(w.calls.generate).toHaveLength(2);
    expect(w.calls.generate[1].user).toContain('Прошлый ответ не подошёл');
    expect(w.calls.generate[0].user).not.toContain('Прошлый ответ не подошёл');
    expect(w.calls.progress).toEqual(['m1:on', 'm1:off']);
  });
  test('дважды дата: больше не спрашиваем, название из записи на месте', async () => {
    const w = world({ meetings: [meeting()], answers: ['25 декабря 2026'] });
    expect(await w.titler.titleOne('m1', { mode: 'backfill' })).toEqual({ status: 'skipped', reason: 'bad-answer', detail: 'date' });
    expect(w.calls.generate).toHaveLength(2);
    expect(w.meetings.get('m1')!.title).toBe(DEFAULT);
  });
  test('модель упала: второй раз не спрашиваем', async () => {
    const w = world({ meetings: [meeting()], answers: [new Error('timeout')] });
    await w.titler.titleOne('m1', { mode: 'backfill' });
    expect(w.calls.generate).toHaveLength(1);
  });
  test('встреча уже названа датой: итоги её исправляют', async () => {
    const w = world({ meetings: [meeting({ title: '25 декабря 2026', origin: 'auto' })], answers: ['Релиз мобильного приложения'], summary: ['completed'] });
    await w.titler.watchSummary('m1');
    expect(w.meetings.get('m1')!.title).toBe('Релиз мобильного приложения');
  });
  test('итоги и расшифровка уходят в запрос', async () => {
    const w = world({ meetings: [meeting()], answers: ['Релиз мобильного приложения'] });
    await w.titler.titleOne('m1', { mode: 'backfill' });
    expect(w.calls.generate[0].user).toContain('переносится на март');
    expect(w.calls.generate[0].user).toContain('сроки релиза мобильного приложения');
  });
});

describe('название: облачный провайдер', () => {
  const cloud: ModelInfo = { configured: true, level: 'cloud', provider: 'openai' };
  test('проход по старым встречам: облаку ничего не уходит, ни чтения текста, ни запроса', async () => {
    const w = world({ meetings: [meeting()], model: cloud, answers: ['Релиз мобильной версии'] });
    const out = await w.titler.titleOne('m1', { mode: 'backfill' });
    expect(out.status === 'skipped' && out.reason).toBe('cloud-not-allowed');
    expect(w.calls.generate).toHaveLength(0);
    expect(w.calls.load).toHaveLength(0);
    expect(w.meetings.get('m1')!.title).toBe(DEFAULT);
  });
  test('неизвестный провайдер (свой сервер) считается облаком', async () => {
    const w = world({ meetings: [meeting()], model: { configured: true, level: 'unknown', provider: 'custom-openai' } });
    const out = await w.titler.titleOne('m1', { mode: 'backfill' });
    expect(out.status === 'skipped' && out.reason).toBe('cloud-not-allowed');
    expect(w.calls.generate).toHaveLength(0);
  });
  test('«Подвести итоги» нажато: название создаётся вместе с итогами', async () => {
    const w = world({ meetings: [meeting()], model: cloud, answers: ['Релиз мобильной версии'], summary: ['processing', 'processing', 'completed'] });
    await w.titler.watchSummary('m1');
    expect(w.calls.generate).toHaveLength(1);
    expect(w.calls.generate[0].allowCloud).toBe(true);
    expect(w.meetings.get('m1')!.title).toBe('Релиз мобильной версии');
  });
  test('итоги готовы, а модель ответила мусором: остаётся дата', async () => {
    for (const bad of ['', 'Встреча по релизу мобильной версии', 'Релиз\nмобильной версии', 'Очень длинное название про релиз мобильной версии приложения']) {
      const w = world({ meetings: [meeting()], model: cloud, answers: [bad], summary: ['completed'] });
      await w.titler.watchSummary('m1');
      expect(w.meetings.get('m1')!.title).toBe(DEFAULT);
    }
  });
  test('«Обновить итоги» у встречи с названием по содержанию: название не перезаписывается', async () => {
    const w = world({ meetings: [meeting({ title: 'Релиз мобильной версии', origin: 'auto' })], model: cloud, answers: ['Бюджет на следующий квартал'], summary: ['processing', 'completed'] });
    await w.titler.watchSummary('m1');
    expect(w.calls.generate).toHaveLength(0);
    expect(w.meetings.get('m1')!.title).toBe('Релиз мобильной версии');
  });
  test('«Обновить итоги» у встречи, оставшейся с датой (прошлый ответ не подошёл): название придумывается', async () => {
    const w = world({ meetings: [meeting({ origin: null })], model: cloud, answers: ['Бюджет на следующий квартал'], summary: ['completed'] });
    await w.titler.watchSummary('m1');
    expect(w.meetings.get('m1')!.title).toBe('Бюджет на следующий квартал');
  });
  test('итоги не получились: название не создаётся', async () => {
    const w = world({ meetings: [meeting()], model: cloud, answers: ['Релиз мобильной версии'], summary: ['processing', 'failed'] });
    await w.titler.watchSummary('m1');
    expect(w.calls.generate).toHaveLength(0);
    expect(w.meetings.get('m1')!.title).toBe(DEFAULT);
  });
  test('итоги не получились: отказ уходит в статистику один раз, готовые не считаются', async () => {
    const w = world({ meetings: [meeting()], model: cloud, answers: ['Релиз мобильной версии'], summary: ['processing', 'failed'] });
    await w.titler.watchSummary('m1');
    expect(w.calls.failed).toEqual(['m1']);
    expect(w.calls.ready).toEqual([]);
  });
  test('итоги упали сразу (облако без ключа): отказ тоже свой', async () => {
    const w = world({ meetings: [meeting()], model: cloud, summary: ['failed'] });
    await w.titler.watchSummary('m1');
    expect(w.calls.failed).toEqual(['m1']);
  });
  test('итоги отменены: это не отказ', async () => {
    const w = world({ meetings: [meeting()], model: cloud, summary: ['processing', 'cancelled'] });
    await w.titler.watchSummary('m1');
    expect(w.calls.failed).toEqual([]);
  });
  test('итоги отменены сразу: название не создаётся', async () => {
    const w = world({ meetings: [meeting()], model: cloud, answers: ['Релиз мобильной версии'], summary: ['cancelled'] });
    await w.titler.watchSummary('m1');
    expect(w.calls.generate).toHaveLength(0);
  });
  test('два слежения за одной встречей: один запрос', async () => {
    const w = world({ meetings: [meeting()], model: cloud, answers: ['Релиз мобильной версии'], summary: ['completed'] });
    await Promise.all([w.titler.watchSummary('m1'), w.titler.watchSummary('m1')]);
    expect(w.calls.generate).toHaveLength(1);
  });
});

describe('название: ручное главнее', () => {
  test('переименовал человек: ни автоматика, ни итоги не трогают', async () => {
    const make = () => world({ meetings: [meeting({ title: DEFAULT, origin: 'manual' })], answers: ['Релиз мобильной версии'], summary: ['completed'] });
    for (const run of [
      (w: ReturnType<typeof make>) => w.titler.titleOne('m1', { mode: 'backfill' }),
      (w: ReturnType<typeof make>) => w.titler.titleOne('m1', { mode: 'after-summary' }),
      (w: ReturnType<typeof make>) => w.titler.watchSummary('m1'),
    ]) {
      const w = make();
      await run(w);
      expect(w.calls.generate).toHaveLength(0);
      expect(w.calls.setAuto).toHaveLength(0);
      expect(w.meetings.get('m1')!.title).toBe(DEFAULT);
    }
  });
  test('своё название без пометки (встреча без папки): название не по умолчанию, не трогается', async () => {
    const w = world({ meetings: [meeting({ title: 'Мой план на неделю' })], answers: ['Релиз мобильной версии'] });
    const out = await w.titler.titleOne('m1', { mode: 'backfill' });
    expect(out.status === 'skipped' && out.reason).toBe('not-default');
    expect(w.calls.generate).toHaveLength(0);
  });
  test('переименовали, пока модель думала: ядро отказывает, название человека на месте', async () => {
    const w = world({ meetings: [meeting()], answers: ['Релиз мобильной версии'] });
    const original = w.meetings.get('m1')!;
    // имитируем переименование посреди запроса: ответ модели приходит после него
    const orig = w.calls.generate.push.bind(w.calls.generate);
    w.calls.generate.push = ((...a: Parameters<typeof orig>) => {
      original.title = 'Мой план';
      return orig(...a);
    }) as typeof orig;
    const out = await w.titler.titleOne('m1', { mode: 'backfill' });
    expect(out.status === 'skipped' && out.reason).toBe('changed');
    expect(original.title).toBe('Мой план');
  });
  test('гонка с пометкой: ядро вернуло manual, название не записано и не объявлено', async () => {
    const w = world({ meetings: [meeting()], answers: ['Релиз мобильной версии'] });
    const origin = w.meetings.get('m1')!;
    // пометка появляется после проверки интерфейса, до записи ядром
    const gen = w.calls.generate.push.bind(w.calls.generate);
    w.calls.generate.push = ((...a: Parameters<typeof gen>) => {
      origin.origin = 'manual';
      return gen(...a);
    }) as typeof gen;
    const out = await w.titler.titleOne('m1', { mode: 'backfill' });
    expect(out.status === 'skipped' && out.reason).toBe('manual');
    expect(w.calls.announced).toHaveLength(0);
    expect(origin.title).toBe(DEFAULT);
  });
});

describe('название: кому положено', () => {
  test('итогов нет: ничего не отправляется, остаётся дата', async () => {
    for (const summary of [null, '', '   ']) {
      const w = world({ meetings: [meeting({ summary })], answers: ['Релиз мобильной версии'] });
      const out = await w.titler.titleOne('m1', { mode: 'backfill' });
      expect(out.status === 'skipped' && out.reason).toBe('no-summary');
      expect(w.calls.generate).toHaveLength(0);
      expect(w.meetings.get('m1')!.title).toBe(DEFAULT);
    }
  });
  test('короткая встреча с итогами: название положено (итоги есть - есть и суть)', async () => {
    const w = world({ meetings: [meeting({ texts: ['Релиз переносим на март'] })], answers: ['Релиз мобильной версии'] });
    expect((await w.titler.titleOne('m1', { mode: 'backfill' })).status).toBe('set');
  });
  test('встреча в корзине и встреча, которой нет', async () => {
    const w = world({ meetings: [meeting()], trashed: ['m1'], answers: ['Релиз мобильной версии'] });
    expect((await w.titler.titleOne('m1', { mode: 'backfill' })).status === 'skipped').toBe(true);
    expect(w.calls.generate).toHaveLength(0);
    const w2 = world({ meetings: [], answers: ['Релиз мобильной версии'] });
    const out = await w2.titler.titleOne('nope', { mode: 'backfill' });
    expect(out.status === 'skipped' && out.reason).toBe('missing');
  });
  test('два запроса к одной встрече одновременно: второй «занято», модель спрошена один раз', async () => {
    const w = world({ meetings: [meeting()], answers: ['Релиз мобильной версии'] });
    const [a, b] = await Promise.all([w.titler.titleOne('m1', { mode: 'backfill' }), w.titler.titleOne('m1', { mode: 'backfill' })]);
    expect([a.status, b.status].sort()).toEqual(['set', 'skipped']);
    expect(w.calls.generate).toHaveLength(1);
  });
});

describe('название: язык итогов', () => {
  test('английские итоги: запрос и название английские, интерфейс русский', async () => {
    const w = world({ meetings: [meeting({ texts: EN_TEXT, summary: EN_SUMMARY })], uiLang: 'ru', answers: ['Mobile release schedule.'] });
    const out = await w.titler.titleOne('m1', { mode: 'backfill' });
    expect(out).toEqual({ status: 'set', title: 'Mobile release schedule' });
    expect(w.calls.generate[0].user).toContain('in English');
  });
  test('итоги на английском, разговор на русском: название на языке итогов', async () => {
    const w = world({ meetings: [meeting({ texts: RU_TEXT, summary: EN_SUMMARY })], uiLang: 'ru', answers: ['Mobile release moves to March'] });
    const out = await w.titler.titleOne('m1', { mode: 'backfill' });
    expect(out).toEqual({ status: 'set', title: 'Mobile release moves to March' });
  });
  test('английские итоги, а модель ответила по-русски: остаётся дата', async () => {
    const w = world({ meetings: [meeting({ texts: EN_TEXT, summary: EN_SUMMARY })], answers: ['Релиз мобильной версии'] });
    const out = await w.titler.titleOne('m1', { mode: 'backfill' });
    expect(out.status === 'skipped' && out.reason).toBe('bad-answer');
    expect(w.meetings.get('m1')!.title).toBe(DEFAULT);
  });
  test('русские итоги: запрос русский, даже при английском интерфейсе', async () => {
    const w = world({ meetings: [meeting()], uiLang: 'en', answers: ['Релиз мобильной версии'] });
    await w.titler.titleOne('m1', { mode: 'backfill' });
    expect(w.calls.generate[0].user).toContain('по-русски');
  });
  test('итоги без букв: язык разговора', async () => {
    const w = world({ meetings: [meeting({ texts: EN_TEXT, summary: '- 1\n- 2' })], uiLang: 'ru', answers: ['Mobile release schedule'] });
    await w.titler.titleOne('m1', { mode: 'backfill' });
    expect(w.calls.generate[0].user).toContain('in English');
  });
});

describe('название: слежение за итогами и запись', () => {
  const cloud: ModelInfo = { configured: true, level: 'cloud', provider: 'openai' };
  test('итоги не начались (запуск не состоялся): слежение заканчивается, запросов нет', async () => {
    const w = world({ meetings: [meeting()], model: cloud, answers: ['Релиз мобильной версии'], summary: ['idle'] });
    await w.titler.watchSummary('m1');
    expect(w.calls.generate).toHaveLength(0);
  });
  test('идёт новая запись: название ждёт; запись не кончилась за отведённое время, значит не сейчас', async () => {
    let recording = true;
    let slept = 0;
    const sleep = async () => {
      slept++;
      if (slept === 3) recording = false;
    };
    expect(await stillBusy(() => recording, 10, 5000, sleep)).toBe(false);
    expect(slept).toBe(3);
    recording = true;
    slept = -1000;
    expect(await stillBusy(() => recording, 4, 5000, sleep)).toBe(true);
  });
  test('записи нет: не ждёт совсем', async () => {
    let slept = 0;
    expect(await stillBusy(() => false, 10, 5000, async () => void slept++)).toBe(false);
    expect(slept).toBe(0);
  });
});

describe('название: сигнал «модель придумывает» (полоса пикселей)', () => {
  test('удача: включается до запроса, выключается после записи и объявления', async () => {
    const w = world({ meetings: [meeting()], answers: ['Сроки мобильного релиза'] });
    await w.titler.titleOne('m1', { mode: 'backfill' });
    expect(w.calls.progress).toEqual(['m1:on', 'm1:off']);
    expect(w.calls.announced).toEqual(['m1']);
  });

  test('ошибка модели и негодный ответ: выключается, дата остаётся', async () => {
    const err = world({ meetings: [meeting()], answers: [new Error('boom')] });
    await err.titler.titleOne('m1', { mode: 'backfill' });
    expect(err.calls.progress).toEqual(['m1:on', 'm1:off']);
    const bad = world({ meetings: [meeting()], answers: ['Обсуждение'] });
    await bad.titler.titleOne('m1', { mode: 'backfill' });
    expect(bad.calls.progress).toEqual(['m1:on', 'm1:off']);
    expect(bad.meetings.get('m1')!.title).toBe(DEFAULT);
  });

  test('отказ до запроса (нет модели, ручное название, нет итогов): полосы нет', async () => {
    const noModel = world({ meetings: [meeting()], model: { configured: false, level: 'unknown', provider: null } });
    await noModel.titler.titleOne('m1', { mode: 'backfill' });
    const manual = world({ meetings: [meeting({ origin: 'manual' })] });
    await manual.titler.titleOne('m1', { mode: 'backfill' });
    const short = world({ meetings: [meeting({ summary: null })] });
    await short.titler.titleOne('m1', { mode: 'backfill' });
    expect([...noModel.calls.progress, ...manual.calls.progress, ...short.calls.progress]).toEqual([]);
  });
});

describe('название сразу после записи (владелец 29.12.2026)', () => {
  test('итогов нет, модель локальная: название по расшифровке', async () => {
    const w = world({ meetings: [meeting({ summary: null, texts: Array(5).fill(RU_TEXT).flat() })], answers: ['Релиз мобильной версии'] });
    expect(await w.titler.titleOne('m1', { mode: 'after-recording' })).toEqual({ status: 'set', title: 'Релиз мобильной версии' });
  });
  test('облачная модель: текст не уходит, остаётся дата', async () => {
    const w = world({ meetings: [meeting({ summary: null })], model: { configured: true, level: 'cloud', provider: 'Claude' }, answers: ['Релиз мобильной версии'] });
    const out = await w.titler.titleOne('m1', { mode: 'after-recording' });
    expect(out.status === 'skipped' && out.reason).toBe('cloud-not-allowed');
    expect(w.calls.generate).toHaveLength(0);
  });
  test('несколько слов или своё название: модель не зовём', async () => {
    for (const [over, reason] of [[{ texts: ['Раз, два, проверка'] }, 'little-text'], [{ title: 'Созвон с Анной' }, 'not-default'], [{ origin: 'manual' }, 'manual']] as const) {
      const w = world({ meetings: [meeting({ summary: null, ...over } as Partial<Fake>)], answers: ['Релиз мобильной версии'] });
      const out = await w.titler.titleOne('m1', { mode: 'after-recording' });
      expect(out.status === 'skipped' && out.reason).toBe(reason);
      expect(w.calls.generate).toHaveLength(0);
    }
  });
});
