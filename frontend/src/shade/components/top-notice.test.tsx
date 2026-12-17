// Место сверху по центру окна (TopNotice): карточка появляется, уходит на месте и освобождает угол.
// Вид и движение в globals.css; здесь присутствие и резерв сверху. bun test src/shade (pnpm test).
import { afterEach, beforeEach, expect, test } from 'bun:test';
import * as React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { TOP_LEAVE_MS, TopNoticeBody } from './TopNotice';
import { resetLangForTests } from '@/shade/lib/lang';
import { topReserve } from '@/shade/lib/notice-stack';

(globalThis as unknown as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
const g = globalThis as unknown as Record<string, unknown>;
let vars: Map<string, string>;

beforeEach(() => {
  vars = new Map();
  g.window = { location: { search: '' }, setTimeout, clearTimeout };
  g.document = {
    documentElement: {
      lang: '',
      style: { setProperty: (k: string, v: string) => void vars.set(k, v), removeProperty: (k: string) => void vars.delete(k) },
    },
  };
  g.ResizeObserver = class {
    observe() {}
    disconnect() {}
  };
  resetLangForTests('ru');
});
afterEach(() => {
  delete g.window;
  delete g.document;
  delete g.ResizeObserver;
});

const CARD = <div data-card="update">Доступна версия 0.5.0-beta.6</div>;
const mount = (node: React.ReactNode) => {
  let r!: TestRenderer.ReactTestRenderer;
  act(() => {
    r = TestRenderer.create(<TopNoticeBody>{node}</TopNoticeBody>, { createNodeMock: () => ({ offsetHeight: 72 }) });
  });
  return r;
};
const item = (r: TestRenderer.ReactTestRenderer) => r.root.findAll((n) => typeof n.props.className === 'string' && n.props.className.includes('shade-top-item'))[0];

test('карточка есть: видна, принимает нажатия, держит место сверху от угла', () => {
  const r = mount(CARD);
  expect(item(r).props['data-leaving']).toBeUndefined();
  expect(item(r).props.className).toContain('pointer-events-auto');
  expect(vars.get('--shade-top-reserve')).toBe(`${topReserve(72)}px`);
});

test('карточку убрали: уходит на месте (тот же узел, data-leaving), потом пропадает и отдаёт место углу', async () => {
  const r = mount(CARD);
  const before = item(r);
  act(() => r.update(<TopNoticeBody>{null}</TopNoticeBody>));
  const leaving = item(r);
  expect(leaving.props['data-leaving']).toBe(true);
  expect(leaving.props['aria-hidden']).toBe(true);
  expect(leaving.props.className).not.toContain('pointer-events-auto');
  // уходящая показывает последний вид, а не пустоту
  expect(r.root.findAll((n) => n.props['data-card'] === 'update')).toHaveLength(1);
  expect(leaving.type).toBe(before.type);
  await act(async () => {
    await new Promise((res) => setTimeout(res, TOP_LEAVE_MS + 30));
  });
  expect(r.toJSON()).toBeNull();
  expect(vars.has('--shade-top-reserve')).toBe(false);
});

test('вернулась, пока уходила: снова видна, без второго узла', () => {
  const r = mount(CARD);
  act(() => r.update(<TopNoticeBody>{null}</TopNoticeBody>));
  act(() => r.update(<TopNoticeBody>{CARD}</TopNoticeBody>));
  expect(item(r).props['data-leaving']).toBeUndefined();
  expect(r.root.findAll((n) => n.props['data-card'] === 'update')).toHaveLength(1);
});

test('карточки не было: ничего не рисуется, угол без резерва', () => {
  const r = mount(null);
  expect(r.toJSON()).toBeNull();
  expect(vars.has('--shade-top-reserve')).toBe(false);
});
