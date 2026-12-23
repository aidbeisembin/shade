import { describe, expect, test } from 'bun:test';
import { activeFilter, emptyHint, nothingYet } from './home-start';

describe('Пустая главная', () => {
  const cases: Array<[string, Parameters<typeof nothingYet>[0], boolean]> = [
    ['первый день: ни встреч, ни корзины', { ready: true, meetings: 0, trashed: 0 }, true],
    ['есть встреча', { ready: true, meetings: 1, trashed: 0 }, false],
    ['встреч нет, но есть что вернуть из корзины', { ready: true, meetings: 0, trashed: 1 }, false],
    ['список ещё читается', { ready: false, meetings: 0, trashed: 0 }, false],
    ['список не прочитался', { ready: false, meetings: 0, trashed: 2 }, false],
  ];
  for (const [name, state, want] of cases) {
    test(name, () => expect(nothingYet(state)).toBe(want));
  }

  test('удалил насовсем последнее из «Корзины»: чипов нет, показан общий список', () => {
    expect(activeFilter('trash', 'all', { ready: true, meetings: 0, trashed: 0 })).toBe('all');
  });
  test('запись уже идёт: кнопку не зовём, она превратилась в капсулу', () => {
    expect(emptyHint(true)).toBe('noMeetingsRecording');
    expect(emptyHint(false)).toBe('noMeetingsHint');
  });
  test('выбранный фильтр не сбивается, пока чипы на месте', () => {
    expect(activeFilter('trash', 'all', { ready: true, meetings: 0, trashed: 3 })).toBe('trash');
    expect(activeFilter('summary', 'all', { ready: true, meetings: 4, trashed: 0 })).toBe('summary');
    expect(activeFilter('trash', 'all', { ready: false, meetings: 0, trashed: 0 })).toBe('trash');
  });
});
