// Склейка реплик при показе и копировании (lib/transcript-view.ts): bun test src/shade (pnpm test).
import { describe, expect, it } from 'bun:test';
import type { Segment } from './meeting';
import { MAX_MERGED_SECONDS, mergeSegments, MERGE_PAUSE_SECONDS, shownSegments } from './transcript-view';

const seg = (id: string, text: string, start: number | null, end: number | null, speaker: string | null = null): Segment => ({
  id,
  speaker,
  text,
  start,
  end,
  clock: null,
});

describe('склейка соседних кусков', () => {
  it('пауза меньше 1,5 с: одна реплика с временем и id первой', () => {
    const merged = mergeSegments([seg('a', 'Повторяйте за мной:', 10, 11.8), seg('b', 'I have been living here', 12.4, 14.9), seg('c', 'for ten years.', 15.2, 16.5)]);
    expect(merged).toEqual([seg('a', 'Повторяйте за мной: I have been living here for ten years.', 10, 16.5)]);
  });
  it('пауза 1,5 с и больше: отдельные реплики', () => {
    expect(MERGE_PAUSE_SECONDS).toBe(1.5);
    const parts = [seg('a', 'Первая фраза.', 0, 2), seg('b', 'Вторая фраза.', 3.5, 5), seg('c', 'Третья.', 6.9, 8)];
    expect(mergeSegments(parts).map((s) => s.id)).toEqual(['a', 'b', 'c']);
  });
  it('куски внахлёст склеиваются', () => {
    expect(mergeSegments([seg('a', 'раз', 0, 3), seg('b', 'два', 2.8, 4)])).toEqual([seg('a', 'раз два', 0, 4)]);
  });
  it('разные говорящие не склеиваются', () => {
    const parts = [seg('a', 'Вопрос?', 0, 1, 'Ольга'), seg('b', 'Ответ.', 1.2, 2, 'Игорь'), seg('c', 'Ещё.', 2.1, 3, 'Игорь')];
    expect(mergeSegments(parts).map((s) => [s.id, s.text])).toEqual([
      ['a', 'Вопрос?'],
      ['b', 'Ответ. Ещё.'],
    ]);
  });
  it('нет времени у одного из двух: как раньше, отдельно', () => {
    expect(mergeSegments([seg('a', 'раз', 0, null), seg('b', 'два', 0.5, 1)])).toHaveLength(2);
    expect(mergeSegments([seg('a', 'раз', 0, 1), seg('b', 'два', null, null)])).toHaveLength(2);
    expect(mergeSegments([])).toEqual([]);
  });
  it('монолог без пауз: реплика не длиннее 35 с, дальше новая', () => {
    expect(MAX_MERGED_SECONDS).toBe(35);
    // Куски по 8 с с паузой 0,5 с: 0-8, 8.5-16.5, 17-25, 25.5-33.5, 34-42, …
    const parts = Array.from({ length: 10 }, (_, i) => seg(`p${i}`, `кусок ${i}`, i * 8.5, i * 8.5 + 8));
    const merged = mergeSegments(parts);
    expect(merged.map((s) => [s.id, s.start, s.end])).toEqual([
      ['p0', 0, 33.5],
      ['p4', 34, 67.5],
      ['p8', 68, 84.5],
    ]);
    for (const s of merged) expect((s.end ?? 0) - (s.start ?? 0)).toBeLessThanOrEqual(MAX_MERGED_SECONDS);
    // Ровно на пределе ещё склеивается
    expect(mergeSegments([seg('a', 'раз', 0, 20), seg('b', 'два', 20.5, 35)])).toHaveLength(1);
  });
  it('галлюцинация на тишине между кусками не попадает в текст и не мешает склейке', () => {
    const shown = shownSegments([seg('a', 'Откройте учебник', 0, 2), seg('h', 'Thank you.', 2.2, 2.6), seg('b', 'на странице двенадцать.', 2.9, 4)]);
    expect(shown).toEqual([seg('a', 'Откройте учебник на странице двенадцать.', 0, 4)]);
  });
  it('копирование берёт то же, что видно: склеенные реплики, время первой', () => {
    const shown = shownSegments([seg('a', 'Good morning,', 61, 62), seg('b', 'everyone.', 62.5, 63), seg('c', 'Начнём.', 70, 71)]);
    expect(shown.map((s) => [s.start, s.text])).toEqual([
      [61, 'Good morning, everyone.'],
      [70, 'Начнём.'],
    ]);
  });
});
