// Обновление: значок в боковой колонке и карточка в стопке по нажатию (UpdateNotice.tsx).
// bun test src/shade (pnpm test).
import { afterEach, beforeEach, expect, mock, test } from 'bun:test';
import * as React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

let phase: { kind: string; version?: string } = { kind: 'ready', version: '0.5.0-beta.7' };
let visible = true;
const calls: string[] = [];
mock.module('next/navigation', () => ({ usePathname: () => '/' }));
mock.module('@/shade/components/ui/tooltip', () => {
  const Pass = ({ children }: { children?: React.ReactNode }) => <>{children}</>;
  return { Tooltip: Pass, TooltipTrigger: Pass, TooltipContent: () => null, TooltipProvider: Pass };
});
mock.module('@/shade/lib/updates', () => {
  const c = {
    setRecording: (on: boolean) => void calls.push(`recording:${on}`),
    check: async () => 'ready',
    dismiss: () => void calls.push('dismiss'),
    install: async () => 'installed',
  };
  return { updateController: () => c, useUpdatePhase: () => ({ phase, visible }), previewUpdate: () => null, scheduleChecks: () => () => undefined };
});

const { UpdateButton, useUpdateFlow } = await import('./UpdateNotice');
const { CornerCard } = await import('./CornerStack');
const { corner } = await import('@/shade/lib/corner');
const { resetLangForTests } = await import('@/shade/lib/lang');

(globalThis as unknown as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
const g = globalThis as unknown as Record<string, unknown>;
let tray: (() => void) | null = null;

beforeEach(() => {
  g.window = {
    location: { search: '' },
    addEventListener: (name: string, fn: () => void) => name === 'check-updates-from-tray' && (tray = fn),
    removeEventListener: () => undefined,
  };
  g.document = { documentElement: { lang: '' } };
  resetLangForTests('ru');
  corner.reset();
  calls.length = 0;
  phase = { kind: 'ready', version: '0.5.0-beta.7' };
  visible = true;
});
afterEach(() => {
  corner.reset();
  delete g.window;
  delete g.document;
});

const render = (node: React.ReactElement) => {
  let r!: TestRenderer.ReactTestRenderer;
  act(() => {
    r = TestRenderer.create(node);
  });
  return r;
};
const Flow = ({ rec }: { rec: boolean }) => {
  useUpdateFlow(rec);
  return null;
};
const card = () => render(<CornerCard entry={corner.getSnapshot()[0]} onDismiss={() => corner.dismiss('update')} />);
const close = (r: TestRenderer.ReactTestRenderer) => act(() => r.root.findAllByType('button').find((b) => b.props['aria-label'] === 'Закрыть')!.props.onClick());

test('готово: значок есть, карточка сама не выскакивает, открывается нажатием', () => {
  const r = render(<UpdateButton isRecording={false} />);
  expect(corner.getSnapshot()).toHaveLength(0);
  act(() => r.root.findByType('button').props.onClick());
  expect(corner.getSnapshot().map((e) => [e.id, e.timeout])).toEqual([['update', null]]);
  expect(JSON.stringify(card().toJSON())).toContain('Обновление 0.5.0-beta.7');
});

test('крестик закрывает карточку, значок остаётся', () => {
  const r = render(<UpdateButton isRecording={false} />);
  act(() => r.root.findByType('button').props.onClick());
  close(card());
  expect(corner.getSnapshot()).toHaveLength(0);
  expect(calls).not.toContain('dismiss');
  expect(r.root.findAllByType('button')).toHaveLength(1);
});

test('«Не получилось» закрыто: значок уходит до следующей проверки', () => {
  phase = { kind: 'failed', version: '0.5.0-beta.7' };
  const r = render(<UpdateButton isRecording={false} />);
  act(() => r.root.findByType('button').props.onClick());
  close(card());
  expect(calls).toContain('dismiss');
});

test('идёт запись: ни значка, ни карточки', () => {
  const r = render(<Flow rec={false} />);
  corner.show({ id: 'update', timeout: null, view: { title: '', render: () => null } });
  act(() => r.update(<Flow rec />));
  expect(corner.getSnapshot()).toHaveLength(0);
  expect(render(<UpdateButton isRecording />).toJSON()).toBeNull();
});

test('обновления нет: пусто', () => {
  phase = { kind: 'idle' };
  visible = false;
  expect(render(<UpdateButton isRecording={false} />).toJSON()).toBeNull();
});

test('«Проверить обновления» в трее: версия уже готова - карточка открывается', async () => {
  render(<Flow rec={false} />);
  await act(async () => {
    tray!();
    await Promise.resolve();
  });
  expect(corner.has('update')).toBe(true);
});
