// Проход по старым встречам (задача 10.12.2026): таблица случаев на подставных зависимостях.
// Что придумывает название и когда оно годится, проверяет title-core.test.ts; здесь только проход:
// кому, когда, отметка «сделано», карточка и «Вернуть». Запуск: bun test src/shade (pnpm test).
import { describe, expect, test } from 'bun:test';
import { isRecordingTitle, parseBackfillState, runBackfill, type BackfillCard, type BackfillDeps, type BackfillState, type Renamed } from './title-backfill';
import type { ModelInfo, SetResult, TitleOutcome } from './title-core';

const OLD_A = 'Meeting 02_11_26_21_34_11';
const OLD_B = 'Meeting 05_11_26_10_00_00';
const OLD_C = 'Meeting 07_11_26_09_40_00';
const LOCAL: ModelInfo = { configured: true, level: 'local', provider: 'builtin-ai' };

interface M {
  id: string;
  title: string;
  /** Что «ответит» titleOne: новое название или причина отказа. */
  answer?: string | null;
}

function world(opts: { meetings: M[]; state?: BackfillState | null; model?: ModelInfo | null; trashed?: string[]; idle?: boolean[]; restore?: Record<string, SetResult | Error> }) {
  const meetings = new Map(opts.meetings.map((m) => [m.id, { ...m }]));
  let state: BackfillState | null = opts.state ?? null;
  const cards: BackfillCard[] = [];
  const calls = { list: 0, titleOne: [] as string[], restore: [] as Renamed[], writes: 0 };
  const idle = [...(opts.idle ?? [])];
  const deps: BackfillDeps = {
    read: () => (state ? JSON.parse(JSON.stringify(state)) : null),
    write: (s) => {
      calls.writes++;
      state = JSON.parse(JSON.stringify(s));
    },
    model: async () => {
      if (opts.model === null) throw new Error('config');
      return opts.model ?? LOCAL;
    },
    list: async () => {
      calls.list++;
      return [...meetings.values()].map(({ id, title }) => ({ id, title }));
    },
    trashed: (id) => (opts.trashed ?? []).includes(id),
    waitIdle: async () => (idle.length ? idle.shift()! : true),
    titleOne: async (id): Promise<TitleOutcome> => {
      calls.titleOne.push(id);
      const m = meetings.get(id)!;
      if (!m.answer) return { status: 'skipped', reason: m.answer === null ? 'no-summary' : 'bad-answer' };
      m.title = m.answer;
      return { status: 'set', title: m.answer };
    },
    restore: async (r) => {
      calls.restore.push(r);
      const forced = opts.restore?.[r.id];
      if (forced instanceof Error) throw forced;
      if (forced) return forced;
      const m = meetings.get(r.id);
      if (!m) return 'missing';
      if (m.title !== r.to) return 'changed';
      m.title = r.from;
      return 'set';
    },
    show: (c) => cards.push(c),
    log: () => undefined,
  };
  return { deps, meetings, cards, calls, state: () => state };
}

const renamedCard = (cards: BackfillCard[]) => cards.find((c): c is Extract<BackfillCard, { kind: 'renamed' }> => c.kind === 'renamed');
const flush = () => new Promise((r) => setTimeout(r, 0));

describe('проход: кому', () => {
  test('название-дата из записи и готовые итоги: переименованы, одна карточка с числом, отметка «сделано»', async () => {
    const w = world({
      meetings: [
        { id: 'a', title: OLD_A, answer: 'Сроки релиза мобильного приложения' },
        { id: 'b', title: OLD_B, answer: 'Бюджет на следующий квартал' },
        { id: 'own', title: 'Мой план на неделю', answer: 'Не должно появиться здесь' },
      ],
    });
    expect(await runBackfill(w.deps)).toBe('done');
    expect(w.calls.titleOne).toEqual(['a', 'b']);
    expect(w.meetings.get('own')!.title).toBe('Мой план на неделю');
    expect(w.cards).toHaveLength(1);
    expect(renamedCard(w.cards)?.count).toBe(2);
    expect(w.state()).toEqual({ v: 1, done: true, renamed: [{ id: 'a', from: OLD_A, to: 'Сроки релиза мобильного приложения' }, { id: 'b', from: OLD_B, to: 'Бюджет на следующий квартал' }] });
  });
  test('похожее на дату, но набранное человеком («Встреча 10 дек, 14:30»): не трогаем', async () => {
    expect(isRecordingTitle(OLD_A)).toBe(true);
    for (const t of ['Встреча 10 дек, 14:30', 'Meeting, Dec 10, 2:30 PM', 'Meeting 02_11_26', '', null]) expect(isRecordingTitle(t)).toBe(false);
  });
  test('встреча в корзине: не трогаем', async () => {
    const w = world({ meetings: [{ id: 'a', title: OLD_A, answer: 'Сроки релиза мобильного приложения' }], trashed: ['a'] });
    await runBackfill(w.deps);
    expect(w.calls.titleOne).toEqual([]);
    expect(w.cards).toEqual([]);
  });
  test('итогов нет или ответ не подошёл: дата остаётся, в карточке не считается', async () => {
    const w = world({
      meetings: [
        { id: 'a', title: OLD_A, answer: null },
        { id: 'b', title: OLD_B, answer: '' },
        { id: 'c', title: OLD_C, answer: 'Бюджет на следующий квартал' },
      ],
    });
    await runBackfill(w.deps);
    expect(w.meetings.get('a')!.title).toBe(OLD_A);
    expect(w.meetings.get('b')!.title).toBe(OLD_B);
    expect(renamedCard(w.cards)?.count).toBe(1);
  });
  test('никого не переименовали: без карточки, но проход сделан', async () => {
    const w = world({ meetings: [{ id: 'a', title: OLD_A, answer: null }] });
    expect(await runBackfill(w.deps)).toBe('done');
    expect(w.cards).toEqual([]);
    expect(w.state()?.done).toBe(true);
  });
});

describe('проход: один раз и только локально', () => {
  test('уже сделан: ничего не читает и не спрашивает', async () => {
    const w = world({ meetings: [{ id: 'a', title: OLD_A, answer: 'Сроки релиза мобильного приложения' }], state: { v: 1, done: true, renamed: [] } });
    expect(await runBackfill(w.deps)).toBe('already');
    expect(w.calls.list).toBe(0);
    expect(w.meetings.get('a')!.title).toBe(OLD_A);
  });
  test('облачная и «неизвестная» модель: тексты не уходят, список не читается, попытка при следующем запуске', async () => {
    for (const model of [{ configured: true, level: 'cloud', provider: 'openai' }, { configured: true, level: 'unknown', provider: 'custom-openai' }] as ModelInfo[]) {
      const w = world({ meetings: [{ id: 'a', title: OLD_A, answer: 'Сроки релиза мобильного приложения' }], model });
      expect(await runBackfill(w.deps)).toBe('cloud');
      expect(w.calls.list).toBe(0);
      expect(w.calls.titleOne).toEqual([]);
      expect(w.state()).toBeNull();
    }
  });
  test('модель не настроена или конфиг не читается: не идёт, не отмечается', async () => {
    for (const model of [{ configured: false, level: 'unknown', provider: null } as ModelInfo, null]) {
      const w = world({ meetings: [{ id: 'a', title: OLD_A, answer: 'x y z' }], model });
      expect(await runBackfill(w.deps)).toBe('no-model');
      expect(w.state()).toBeNull();
    }
  });
  test('список не прочитался: не отмечается, попытка при следующем запуске', async () => {
    const w = world({ meetings: [] });
    w.deps.list = async () => {
      throw new Error('database is locked');
    };
    expect(await runBackfill(w.deps)).toBe('list-failed');
    expect(w.state()).toBeNull();
  });
});

describe('проход: запись и сбой посреди прохода', () => {
  test('идёт запись и не кончилась: проход отложен, сделанное записано, потом продолжается с карточкой на всех', async () => {
    const w = world({
      meetings: [
        { id: 'a', title: OLD_A, answer: 'Сроки релиза мобильного приложения' },
        { id: 'b', title: OLD_B, answer: 'Бюджет на следующий квартал' },
      ],
      idle: [true, false],
    });
    expect(await runBackfill(w.deps)).toBe('busy');
    expect(w.cards).toEqual([]);
    expect(w.state()).toEqual({ v: 1, done: false, renamed: [{ id: 'a', from: OLD_A, to: 'Сроки релиза мобильного приложения' }] });
    expect(await runBackfill(w.deps)).toBe('done');
    expect(w.calls.titleOne).toEqual(['a', 'b']);
    expect(renamedCard(w.cards)?.count).toBe(2);
  });
  test('Shade закрыли посреди прохода: продолжение не трогает уже переименованные, «Вернуть» возвращает и их', async () => {
    const w = world({
      meetings: [
        { id: 'a', title: 'Сроки релиза мобильного приложения' },
        { id: 'b', title: OLD_B, answer: 'Бюджет на следующий квартал' },
      ],
      state: { v: 1, done: false, renamed: [{ id: 'a', from: OLD_A, to: 'Сроки релиза мобильного приложения' }] },
    });
    await runBackfill(w.deps);
    expect(w.calls.titleOne).toEqual(['b']);
    const card = renamedCard(w.cards)!;
    expect(card.count).toBe(2);
    card.revert();
    await flush();
    expect(w.meetings.get('a')!.title).toBe(OLD_A);
    expect(w.meetings.get('b')!.title).toBe(OLD_B);
  });
  test('отметка испорчена: проход как в первый раз', () => {
    for (const raw of [null, '', 'nope', '{"v":2}', '{"v":1,"done":"yes","renamed":[]}']) expect(parseBackfillState(raw)).toBeNull();
    expect(parseBackfillState('{"v":1,"done":false,"renamed":[{"id":"a","from":"x","to":"y"},{"id":1}]}')).toEqual({ v: 1, done: false, renamed: [{ id: 'a', from: 'x', to: 'y' }] });
  });
});

describe('«Вернуть»', () => {
  const two = () =>
    world({
      meetings: [
        { id: 'a', title: OLD_A, answer: 'Сроки релиза мобильного приложения' },
        { id: 'b', title: OLD_B, answer: 'Бюджет на следующий квартал' },
      ],
    });
  test('все прежние названия на месте, карточка «Названия вернулись» с числом', async () => {
    const w = two();
    await runBackfill(w.deps);
    renamedCard(w.cards)!.revert();
    await flush();
    expect(w.meetings.get('a')!.title).toBe(OLD_A);
    expect(w.meetings.get('b')!.title).toBe(OLD_B);
    expect(w.calls.restore.map((r) => [r.id, r.to, r.from])).toEqual([
      ['a', 'Сроки релиза мобильного приложения', OLD_A],
      ['b', 'Бюджет на следующий квартал', OLD_B],
    ]);
    expect(w.cards.at(-1)).toEqual({ kind: 'reverted', count: 2 });
    expect(w.state()).toEqual({ v: 1, done: true, renamed: [] });
  });
  test('человек успел переименовать встречу: его название остаётся, остальные возвращаются', async () => {
    const w = two();
    await runBackfill(w.deps);
    w.meetings.get('a')!.title = 'Моё название';
    renamedCard(w.cards)!.revert();
    await flush();
    expect(w.meetings.get('a')!.title).toBe('Моё название');
    expect(w.meetings.get('b')!.title).toBe(OLD_B);
    expect(w.cards.at(-1)).toEqual({ kind: 'reverted', count: 1 });
  });
  test('ядро отказало: карточка ошибки с причиной, невозвращённая остаётся в отметке', async () => {
    const w = world({
      meetings: [
        { id: 'a', title: OLD_A, answer: 'Сроки релиза мобильного приложения' },
        { id: 'b', title: OLD_B, answer: 'Бюджет на следующий квартал' },
      ],
      restore: { b: new Error('database is locked') },
    });
    await runBackfill(w.deps);
    renamedCard(w.cards)!.revert();
    await flush();
    expect(w.meetings.get('a')!.title).toBe(OLD_A);
    const last = w.cards.at(-1)!;
    expect(last.kind).toBe('revert-failed');
    expect(last.kind === 'revert-failed' && last.error).toContain('database is locked');
    expect(w.state()?.renamed.map((r) => r.id)).toEqual(['b']);
  });
});
