// Карточка обновления (UpdateCard): что видно на каждом шаге. bun test src/shade (pnpm test).
import { afterEach, beforeEach, expect, mock, test } from 'bun:test';
import * as React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { UpdateCard } from './UpdateCard';
import { resetLangForTests } from '@/shade/lib/lang';

const opened: unknown[] = [];
// Подмена модуля действует на весь прогон bun: остальные команды падают, как без ядра в тестах
mock.module('@tauri-apps/api/core', () => ({
  invoke: async (cmd: string, args: unknown) => {
    if (cmd !== 'open_external_url') throw new Error(`no Tauri in tests: ${cmd}`);
    opened.push({ cmd, args });
  },
}));

(globalThis as unknown as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
const g = globalThis as unknown as Record<string, unknown>;

beforeEach(() => {
  g.window = { location: { search: '' }, localStorage: undefined, sessionStorage: undefined };
  g.document = { documentElement: { lang: '' } };
  resetLangForTests('ru');
});
afterEach(() => {
  resetLangForTests('ru');
  delete g.window;
  delete g.document;
});

const label = (b: TestRenderer.ReactTestInstance) => b.findAll((n) => typeof n.children?.[0] === 'string').map((n) => n.children.join('')).join(' ');

function render(phase: React.ComponentProps<typeof UpdateCard>['phase']) {
  const calls = { update: 0, close: 0 };
  let r!: TestRenderer.ReactTestRenderer;
  act(() => {
    r = TestRenderer.create(<UpdateCard phase={phase} onUpdate={() => calls.update++} onClose={() => calls.close++} />);
  });
  const text = () => JSON.stringify(r.toJSON());
  const buttons = () => r.root.findAllByType('button');
  const all = () => buttons().filter((b) => b.props['aria-label'] !== 'Закрыть');
  const whatsNew = () => all().filter((b) => b.props['data-whats-new'] !== undefined);
  const action = () => all().filter((b) => !whatsNew().includes(b));
  return { r, calls, text, buttons, action, whatsNew };
}

test('готово: «Вышло обновление» и «Обновить», ставит только по кнопке', () => {
  const { text, buttons, calls, action } = render({ kind: 'ready', version: '0.5.0-beta.2' });
  expect(text()).toContain('Вышло обновление');
  // номер сборки человеку ничего не говорит
  expect(text()).not.toContain('0.5.0');
  expect(text()).toContain('Обновить');
  expect(action()).toHaveLength(1);
  const update = action()[0];
  expect(calls.update).toBe(0);
  act(() => update.props.onClick());
  expect(calls.update).toBe(1);
  const close = buttons().find((b) => b.props['aria-label'] === 'Закрыть');
  expect(close).toBeTruthy();
});

test('ставится: кнопка занята, крестика нет', () => {
  const { text, buttons, action } = render({ kind: 'installing', version: '0.5.0-beta.2' });
  expect(text()).toContain('Обновляю…');
  expect(buttons().every((b) => b.props['aria-label'] !== 'Закрыть')).toBe(true);
  expect(action()).toHaveLength(1);
  expect(action()[0].props.disabled).toBe(true);
});

test('не получилось: текущая версия на месте, без «Обновить»', () => {
  const { text, buttons, action } = render({ kind: 'failed', version: '0.5.0-beta.2' });
  expect(text()).toContain('Не получилось обновить');
  expect(text()).toContain('Текущая версия на месте');
  expect(action()).toHaveLength(0);
  expect(buttons().some((b) => b.props['aria-label'] === 'Закрыть')).toBe(true);
});

test('английский', () => {
  resetLangForTests('en');
  const { text } = render({ kind: 'ready', version: '0.5.0-beta.2' });
  expect(text()).toContain('Update available');
  expect(text()).toContain('Update');
});

test('готово: «Что нового» тихой ссылкой, открывает страницу этой версии и не ставит обновление', () => {
  opened.length = 0;
  const { calls, whatsNew, action } = render({ kind: 'ready', version: '0.5.0-beta.6' });
  expect(whatsNew()).toHaveLength(1);
  expect(label(whatsNew()[0])).toBe('Что нового');
  // кнопка-пилюля одна: «Обновить»
  expect(action()).toHaveLength(1);
  expect(whatsNew()[0].props.className).toContain('text-link');
  expect(whatsNew()[0].props.className).not.toMatch(/(^|\s)underline(\s|$)|rounded-full/);
  act(() => whatsNew()[0].props.onClick());
  expect(calls.update).toBe(0);
  expect(opened).toEqual([{ cmd: 'open_external_url', args: { url: 'https://aidbeisembin.com/shade/whats-new/0-5-0-beta-6' } }]);
});

test('ставится и не получилось: «Что нового» не мешает', () => {
  expect(render({ kind: 'installing', version: '0.5.0-beta.6' }).whatsNew()).toHaveLength(0);
  expect(render({ kind: 'failed', version: '0.5.0-beta.6' }).whatsNew()).toHaveLength(0);
});

test('ранняя версия: страницы выпуска нет, ссылки тоже, «Обновить» на месте', () => {
  const { whatsNew, action, text } = render({ kind: 'ready', version: '0.5.0-beta.6.23' });
  expect(whatsNew()).toHaveLength(0);
  expect(action()).toHaveLength(1);
  expect(text()).toContain('Встречи и настройки останутся');
});

test('английский: «What’s new» ведёт на английскую страницу', () => {
  resetLangForTests('en');
  opened.length = 0;
  const { whatsNew } = render({ kind: 'ready', version: '0.5.0-beta.6' });
  act(() => whatsNew()[0].props.onClick());
  expect(opened).toEqual([{ cmd: 'open_external_url', args: { url: 'https://aidbeisembin.com/shade/en/whats-new/0-5-0-beta-6' } }]);
});
