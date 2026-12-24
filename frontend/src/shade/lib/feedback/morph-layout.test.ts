import { describe, expect, test } from 'bun:test';
import { morphPlace } from './morph-layout';

// Окно 640: плитка 552 px, поля 20; кнопка 240 px под подписью у левого края
const TILE_640 = { left: 100, right: 600 };

describe('форма «Написать отзыв» не выходит за плитку', () => {
  test('широкое окно: правым краем по кнопке', () => {
    expect(morphPlace({ left: 800, right: 1040 }, { left: 100, right: 1040 }, 380)).toEqual({ width: 380, x: -140 });
  });
  test('окно 640, кнопка слева: форма от левого поля', () => {
    expect(morphPlace({ left: 100, right: 340 }, TILE_640, 380)).toEqual({ width: 380, x: 0 });
  });
  test('кнопка посередине: форма прижата к левому полю, а не за ним', () => {
    expect(morphPlace({ left: 150, right: 390 }, TILE_640, 380)).toEqual({ width: 380, x: -50 });
  });
  test('места меньше формы: сужается до плитки', () => {
    expect(morphPlace({ left: 100, right: 340 }, { left: 100, right: 420 }, 380)).toEqual({ width: 320, x: 0 });
  });
  test('замер не удался: прежнее поведение, ширина не ноль', () => {
    expect(morphPlace({ left: 0, right: 0 }, { left: 0, right: 0 }, 380)).toEqual({ width: 380, x: -380 });
  });
  test('при любой ширине окна форма целиком между полями', () => {
    for (let right = 420; right <= 1600; right += 7) {
      for (let left = 100; left + 240 <= right; left += 13) {
        const p = morphPlace({ left, right: left + 240 }, { left: 100, right }, 380);
        expect(left + p.x).toBeGreaterThanOrEqual(100);
        expect(left + p.x + p.width).toBeLessThanOrEqual(right);
      }
    }
  });
});
