import { describe, expect, test } from 'bun:test';
import { finishedSummaries } from './summary-watch';

const read = (answers: Record<string, string | Error>) => async (id: string) => {
  const a = answers[id];
  if (a instanceof Error) throw a;
  return a;
};

describe('итоги готовятся, а человек на главной', () => {
  test('готовы: встречу пора перечитать', async () => {
    expect(await finishedSummaries(['a', 'b'], read({ a: 'completed', b: 'processing' }))).toEqual(['a']);
  });
  test('не вышли или отменены: спиннер тоже уходит', async () => {
    expect(await finishedSummaries(['a', 'b', 'c'], read({ a: 'failed', b: 'cancelled', c: 'idle' }))).toEqual(['a', 'b', 'c']);
  });
  test('все виды «ещё идёт», в любом регистре: ждём', async () => {
    expect(await finishedSummaries(['a', 'b', 'c'], read({ a: 'PENDING', b: 'regenerating', c: 'started' }))).toEqual([]);
  });
  test('ядро не ответило: ждём следующего раза, остальные не страдают', async () => {
    expect(await finishedSummaries(['a', 'b'], read({ a: new Error('database is locked'), b: 'completed' }))).toEqual(['b']);
  });
});
