// Таблица случаев замены черновика: docs/isolation.md, раздел 26.
import { describe, expect, test } from 'bun:test';
import { applyDraft, draftLines, EMPTY_DRAFT, HOLD_MS, type DraftWord } from './live-draft';

const w = (text: string, start: number, piece: number, join = false): DraftWord => ({ text, start, end: start + 0.4, join, piece });
const texts = (lines: { text: string }[]) => lines.map((l) => l.text);

describe('черновик живого текста', () => {
  const both = applyDraft(EMPTY_DRAFT, { words: [w('раз', 1, 1), w('два', 2, 1), w('три', 7.2, 7), w('!', 7.6, 7, true)], until: 0 }, 0);

  test('строка на каждый кусок речи, со временем куска', () => {
    expect(draftLines(both, 0, 0)).toEqual([
      { start: 1, text: 'раз два' },
      { start: 7, text: 'три!' },
    ]);
  });

  test('точный текст пришёл раньше события: его слова не дублируются', () => {
    expect(texts(draftLines(both, 7, 0))).toEqual(['три!']);
  });

  test('событие пришло раньше точного текста: слова держатся и сменяются разом', () => {
    const next = applyDraft(both, { words: [w('три', 7.2, 7)], until: 7 }, 100);
    expect(texts(draftLines(next, 0, 105))).toEqual(['раз два', 'три']);
    expect(texts(draftLines(next, 7, 110))).toEqual(['три']);
  });

  test('кусок без речи: слова уходят сами через HOLD_MS', () => {
    const next = applyDraft(both, { words: [], until: 9 }, 100);
    expect(draftLines(next, 0, 100 + HOLD_MS - 1)).toHaveLength(2);
    expect(draftLines(next, 0, 100 + HOLD_MS)).toEqual([]);
  });

  test('два куска закончены подряд: ни один не пропал и порядок прежний', () => {
    const first = applyDraft(both, { words: [w('три', 7.2, 7)], until: 7 }, 100);
    const second = applyDraft(first, { words: [w('четыре', 10, 9.5)], until: 9 }, 120);
    expect(texts(draftLines(second, 0, 125))).toEqual(['раз два', 'три', 'четыре']);
    expect(texts(draftLines(second, 9, 130))).toEqual(['четыре']);
  });

  test('черновик передумал слово: старое не держится', () => {
    const next = applyDraft(both, { words: [w('рад', 1, 1)], until: 0 }, 50);
    expect(texts(draftLines(next, 0, 51))).toEqual(['рад']);
  });

  test('черновик выключился: экран чист, точный текст идёт как раньше', () => {
    const off = applyDraft(both, { words: [], until: 0 }, 50);
    expect(draftLines(off, 0, 51)).toEqual([]);
  });

  test('новая запись после длинной: время с нуля, замена работает', () => {
    const long = applyDraft(both, { words: [], until: 3600 }, 50);
    const fresh = applyDraft(applyDraft(long, { words: [], until: 0 }, 400), { words: [w('снова', 1, 1)], until: 0 }, 900);
    const done = applyDraft(fresh, { words: [], until: 3 }, 1000);
    expect(texts(draftLines(done, 0, 1001))).toEqual(['снова']);
  });
});
