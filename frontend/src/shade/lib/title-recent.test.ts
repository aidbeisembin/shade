import { describe, expect, test } from 'bun:test';
import type { TitleOutcome } from './title-core';
import { nameRecent, recordedAt, type RecentDeps } from './title-recent';

const NOW = new Date(2026, 11, 29, 20, 0, 0).getTime();
const set: TitleOutcome = { status: 'set', title: 'Прогрессивные бонусы' };
const skip = (reason: string) => ({ status: 'skipped', reason }) as TitleOutcome;

function world(list: Array<[id: string, title: string]>, outs: Record<string, TitleOutcome> = {}, over: Partial<RecentDeps> = {}) {
  const calls: string[] = [];
  let asked: string[] = [];
  const deps: RecentDeps = {
    asked: () => [...asked],
    remember: (ids) => (asked = ids),
    list: async () => list.map(([id, title]) => ({ id, title })),
    trashed: (id) => id === 'trash',
    waitIdle: async () => true,
    titleOne: async (id) => (calls.push(id), outs[id] ?? set),
    now: () => NOW,
    ...over,
  };
  return { deps, calls, asked: () => asked };
}
const T = 'Meeting 29_12_26_17_11_05';

describe('добор названий при запуске', () => {
  test('дата записи читается из названия', () => {
    expect(recordedAt(T)).toBe(new Date(2026, 11, 29, 17, 11, 5).getTime());
    expect(recordedAt('Встреча с подрядчиком')).toBeNull();
  });
  test('только недавние, с названием от записи и не из корзины', async () => {
    const w = world([['a', T], ['own', 'Композиция карточек'], ['old', 'Meeting 01_12_26_10_00_00'], ['trash', T]]);
    expect(await nameRecent(w.deps)).toBe(1);
    expect(w.calls).toEqual(['a']);
  });
  test('ответ не подошёл: второй раз не спрашиваем; сбой: спросим при следующем запуске', async () => {
    const w = world([['bad', T], ['err', T]], { bad: skip('bad-answer'), err: skip('error') });
    await nameRecent(w.deps);
    await nameRecent(w.deps);
    expect(w.calls).toEqual(['bad', 'err', 'err']);
  });
  test('облачная модель или нет модели: дальше не идём и попытку не тратим', async () => {
    for (const reason of ['cloud-not-allowed', 'no-model']) {
      const w = world([['a', T], ['b', T]], { a: skip(reason) });
      expect(await nameRecent(w.deps)).toBe(0);
      expect(w.calls).toEqual(['a']);
      expect(w.asked()).toEqual([]);
    }
  });
  test('идёт запись и не кончается: ничего не спрашиваем', async () => {
    const w = world([['a', T]], {}, { waitIdle: async () => false });
    await nameRecent(w.deps);
    expect(w.calls).toEqual([]);
  });
});
