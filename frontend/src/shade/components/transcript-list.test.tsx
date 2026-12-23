// Живая лента: скрытый текст реплики (.sr-only, position: absolute) есть только пока она печатается.
// Над холстом свечения WebKit заводит слой на каждый такой элемент: на длинной встрече их были тысячи,
// и каждое движение полос громкости пересчитывало все. bun test src/shade
import { afterEach, beforeEach, expect, test } from 'bun:test';
import * as React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { TranscriptList } from './TranscriptList';
import type { Segment } from '@/shade/lib/meeting';

const g = globalThis as unknown as Record<string, unknown>;
const saved = { window: g.window, document: g.document, raf: g.requestAnimationFrame, caf: g.cancelAnimationFrame };
let frames: Array<(t: number) => void> = [];
let visibility = 'visible';
beforeEach(() => {
  g.IS_REACT_ACT_ENVIRONMENT = true;
  frames = [];
  visibility = 'visible';
  g.window = { setTimeout, clearTimeout };
  g.document = { get visibilityState() { return visibility; } };
  g.requestAnimationFrame = (cb: (t: number) => void) => frames.push(cb);
  g.cancelAnimationFrame = () => undefined;
});
afterEach(() => {
  g.window = saved.window;
  g.document = saved.document;
  g.requestAnimationFrame = saved.raf;
  g.cancelAnimationFrame = saved.caf;
});

const seg = (id: string, text: string): Segment => ({ id, text, speaker: null, start: 0, end: 1, clock: null });
const NONE: ReadonlySet<string> = new Set();
const hidden = (r: TestRenderer.ReactTestRenderer) => r.root.findAll((n) => n.type === 'span' && n.props.className === 'sr-only');
const typing = (r: TestRenderer.ReactTestRenderer) => r.root.findAll((n) => n.type === 'span' && n.props['aria-hidden'] === true && !n.props.className);
const text = (r: TestRenderer.ReactTestRenderer) => JSON.stringify(r.toJSON());
async function show(segments: Segment[]) {
  let r!: TestRenderer.ReactTestRenderer;
  await act(async () => void (r = TestRenderer.create(<TranscriptList segments={segments} live settledIds={NONE} />)));
  return r;
}
const frameAt = (ms: number) => act(async () => frames.splice(0).forEach((cb) => cb(performance.now() + ms)));

test('пока реплика печатается, диктор получает её целиком из скрытого текста', async () => {
  const r = await show([seg('a', 'Договорились на пятницу')]);
  expect(hidden(r)).toHaveLength(1);
  expect(typing(r)).toHaveLength(1);
});

test('допечатанная реплика: скрытого текста нет, видимый остаётся в том же элементе', async () => {
  const r = await show([seg('a', 'Договорились на пятницу')]);
  const before = hidden(r)[0].instance ?? hidden(r)[0].parent;
  await frameAt(5000);
  expect(hidden(r)).toHaveLength(0);
  expect(typing(r)).toHaveLength(0);
  expect(text(r).split('Договорились на пятницу')).toHaveLength(2);
  // Тот же родитель и один span с текстом: для диктора ничего не добавилось и не изменилось
  const span = r.root.find((n) => n.type === 'span' && n.children[0] === 'Договорились на пятницу');
  expect(span.instance ?? span.parent).toBe(before);
});

test('длинная встреча: скрытый текст только у реплик, которые ещё печатаются', async () => {
  const many = Array.from({ length: 300 }, (_, i) => seg(`s${i}`, `Реплика ${i}`));
  const r = await show(many);
  await frameAt(5000);
  await act(async () => r.update(<TranscriptList segments={[...many, seg('new', 'Новая')]} live settledIds={NONE} />));
  expect(hidden(r)).toHaveLength(1);
});

test('окно скрыто: реплика сразу целиком, печатать некому', async () => {
  visibility = 'hidden';
  const r = await show([seg('a', 'Пока окно свёрнуто')]);
  expect(hidden(r)).toHaveLength(0);
  expect(frames).toHaveLength(0);
  expect(text(r)).toContain('Пока окно свёрнуто');
});
