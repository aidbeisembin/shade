// Полосы уровня звука в капсуле записи (lib/level-bars.ts).
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { EASE_MS, STEP_MS, createLevelBars } from './level-bars';

const LOUD = 1;

describe('полосы уровня', () => {
  test('шаг раз в 100 мс: до него новой полосы нет, после пик встаёт справа', () => {
    const bars = createLevelBars(3, 0);
    bars.push(LOUD, STEP_MS - 1);
    expect(bars.heights(STEP_MS - 1 + EASE_MS)).toEqual([0, 0, 0]);
    bars.push(0, STEP_MS); // пик шага берётся из прошлого события
    expect(bars.heights(STEP_MS + EASE_MS)).toEqual([0, 0, 1]);
  });

  test('высота доезжает плавно и линейно, как раньше у CSS', () => {
    const bars = createLevelBars(2, 0);
    bars.push(LOUD, STEP_MS);
    expect(bars.heights(STEP_MS)[1]).toBeCloseTo(0);
    expect(bars.heights(STEP_MS + EASE_MS / 2)[1]).toBeCloseTo(0.5);
    expect(bars.heights(STEP_MS + EASE_MS)[1]).toBeCloseTo(1);
  });

  test('новый шаг посреди движения начинается с текущей высоты, без скачка', () => {
    const bars = createLevelBars(1, 0);
    bars.push(LOUD, STEP_MS);
    const before = bars.heights(STEP_MS * 2)[0];
    bars.push(0, STEP_MS * 2);
    expect(before).toBeGreaterThan(0);
    expect(bars.heights(STEP_MS * 2)[0]).toBeCloseTo(before);
  });

  test('без плавности (меньше движения) высота встаёт сразу', () => {
    const bars = createLevelBars(1, 0, 0);
    bars.push(LOUD, STEP_MS);
    expect(bars.heights(STEP_MS)[0]).toBe(1);
  });
});

// Причина роста памяти: CSS-переход на полосах заводил 90 анимаций WebKit в секунду,
// и страница за минуту записи набирала около 25 МБ
test('у движущихся полос нет CSS-перехода', () => {
  const css = readFileSync(join(import.meta.dir, '../styles/globals.css'), 'utf8');
  const rule = css.match(/\n\.shade-level-bar \{([^}]*)\}/)?.[1];
  expect(rule).toBeDefined();
  expect(rule).not.toContain('transition');
});
