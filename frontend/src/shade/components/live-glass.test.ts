// Живое стекло: только нажатие и наведение, без бесконечных анимаций; уровень звука и кнопка записи не тронуты.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const css = readFileSync(join(import.meta.dir, '../styles/globals.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const dock = readFileSync(join(import.meta.dir, 'RecordDock.tsx'), 'utf8');

/** Все правила `селектор { тело }`, в чьём селекторе есть part; media: тело ближайшего @media или '' */
function rules(part: string) {
  const out: { selector: string; body: string; media: string }[] = [];
  const stack: string[] = [];
  let from = 0;
  for (let i = 0; i < css.length; i++) {
    if (css[i] === '{') {
      stack.push(css.slice(from, i).trim());
      from = i + 1;
    } else if (css[i] === '}') {
      const selector = stack.pop() ?? '';
      if (selector.includes(part)) out.push({ selector, body: css.slice(from, i), media: stack.find((s) => s.startsWith('@media')) ?? '' });
      from = i + 1;
    } else if (css[i] === ';' && stack.length === 0) from = i + 1;
  }
  return out;
}

describe('Живое стекло', () => {
  test('капсула записи и круглые кнопки: ни одной анимации, только переходы', () => {
    const live = [...rules('.shade-glass-live'), ...rules('.shade-icon-btn')];
    expect(live.length).toBeGreaterThan(8);
    expect(live.filter((r) => /animation/.test(r.body))).toEqual([]);
  });

  test('блик переливается только при наведении: переход у кромки, а не у всей капсулы', () => {
    expect(rules('.shade-glass-live::before').some((r) => /transition:\s*--glint/.test(r.body))).toBe(true);
    expect(css).toMatch(/@property --glint \{[^}]*inherits: false/);
  });

  test('просьба меньше двигать: ни сплющивания, ни пружины', () => {
    const still = [...rules('.shade-glass-live'), ...rules('.shade-icon-btn')].filter((r) => r.media.includes('prefers-reduced-motion'));
    const pressed = still.filter((r) => r.selector.includes(':active'));
    expect(pressed.length).toBe(2);
    for (const r of pressed) expect(r.body).toContain('scale: none');
    for (const r of still) expect(r.body).not.toContain('--live-spring');
  });

  test('просьба меньше прозрачности: сплошной фон ставит .shade-glass, живое стекло его не перебивает', () => {
    expect(rules('.shade-glass-live').filter((r) => /background:|backdrop-filter/.test(r.body) && !r.selector.includes('::before'))).toEqual([]);
  });

  test('живое стекло только у капсулы, меню и диалоги на сплошной подложке', () => {
    expect(dock.match(/shade-glass-live/g)?.length).toBe(1);
    expect(rules('.shade-glass-live').some((r) => /shade-glass-(pop|dense)/.test(r.selector))).toBe(false);
  });

  test('столбики уровня без переходов: они меняются много раз в секунду', () => {
    for (const r of rules('.shade-level-bar').filter((x) => !x.selector.includes('data-paused'))) expect(r.body).not.toMatch(/transition|animation/);
  });
});
