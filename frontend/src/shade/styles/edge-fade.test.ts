// Затемнение под кнопкой записи не рисует полос на пустом фоне (владелец 28.12.2026): на каждой
// ступени тон плитки поверх самой плитки после округления остаётся тоном плитки, в обеих темах.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'bun:test';

const css = readFileSync(join(import.meta.dir, 'globals.css'), 'utf8');
const rule = css.match(/\.shade-edge-fade-bottom::after \{[^}]*background:\n([\s\S]*?);/)?.[1] ?? '';
const strips = [...rule.matchAll(/hsl\(var\(--head-surface\)(?: \/ ([\d.]+))?\) 0 0\) 0 (\d+)px \/ 100% (\d+)px/g)].map((m) => ({ a: Number(m[1] ?? 1), top: Number(m[2]), h: Number(m[3]) }));
const alphas = strips.map((s) => s.a);
/** Тон --card из тем по шкале 0-255. */
const exact = [...css.matchAll(/--card: 0 0% ([\d.]+)%;/g)].map((m) => (Number(m[1]) / 100) * 255);
const card = exact.map(Math.round);

/** Смешение с предварительным умножением и округлением до 8 бит, как у движка. */
const over = (tone: number, a: number) => {
  const a8 = Math.round(a * 255);
  return Math.round((tone * a8) / 255) + Math.round((tone * (255 - a8)) / 255);
};

describe('затемнение снизу', () => {
  it('полосы и тона плитки нашлись', () => {
    expect(alphas.length).toBe(18);
    expect(card).toContain(18);
    expect(card).toContain(255);
  });
  it('тон плитки целый: 7 % были бы 17,85 и давали полосы', () => {
    exact.forEach((tone, i) => expect(Math.abs(tone - card[i])).toBeLessThan(0.01));
  });
  it('на пустом фоне цвет не меняется ни на одной ступени', () => {
    for (const tone of new Set(card)) for (const a of alphas) expect(over(tone, a)).toBe(tone);
  });
  it('полосы стоят встык до самого низа (156 px)', () => {
    strips.slice(1).forEach((s, i) => expect(s.top).toBe(strips[i].top + strips[i].h));
    expect(strips[17].top + strips[17].h).toBe(156);
  });
  it('каждая ступень плотнее прежней и не грубее 6 %', () => {
    alphas.forEach((a, i) => {
      const step = a - (alphas[i - 1] ?? 0);
      expect(step).toBeGreaterThan(0);
      expect(step).toBeLessThan(0.06);
    });
  });
});
