import { describe, expect, it } from 'bun:test';
import { TimeLeft } from './time-left';

const run = (steps: [ms: number, percent: number][]) => {
  let now = 0;
  const left = new TimeLeft(() => now);
  return steps.map(([ms, p]) => ((now += ms), left.push(p)));
};

describe('сколько осталось', () => {
  it('до и после распознавания и на первых процентах молчит', () => {
    expect(run([[0, 5], [1000, 20], [1000, 25], [6000, 26], [6000, 27]])).toEqual([null, null, null, null, null]);
    expect(run([[0, 80], [10, 90], [10, 100]])).toEqual([null, null, null]);
  });
  it('по скорости: 20 с на процент, на 30 % осталось 50 процентов - 17 минут', () => {
    expect(run([[0, 25], [20_000, 26], [20_000, 27], [20_000, 28], [20_000, 29], [20_000, 30]]).at(-1)).toBe(17);
  });
  it('Mac спал час: сон в скорость не идёт', () => {
    expect(run([[0, 25], [20_000, 26], [3_600_000, 26], [20_000, 27], [20_000, 28]]).at(-1)).toBe(17);
  });
  it('почти готово: не меньше минуты', () => {
    expect(run([[0, 70], [1000, 75], [1000, 79]]).at(-1)).toBe(1);
  });
});
