// Одна ширина и одна ось у всех уведомлений: bun test src/shade (pnpm test).
import { describe, expect, test } from 'bun:test';
import { NOTICE_WIDTH, noticeWidth, STACK_GAP, stackLift } from './notice-stack';

describe('noticeWidth: одна ширина у карточек и капсулы записи', () => {
  test('обычное и широкое окно: 520 px', () => {
    expect(NOTICE_WIDTH).toBe(520);
    for (const column of [1004, 1400, 552]) expect(noticeWidth(column)).toBe(520);
  });
  test('минимальное окно 640 (колонка 544): вся колонка минус поля по 16 px', () => {
    expect(noticeWidth(544)).toBe(512);
  });
  test('колонки нет: не отрицательная', () => {
    expect(noticeWidth(0)).toBe(0);
  });
});

describe('stackLift: стопка стоит над записью', () => {
  test('кнопка записи 104 px, капсула 72 px: выше на зазор', () => {
    expect(stackLift(104)).toBe(104 + STACK_GAP);
    expect(stackLift(72)).toBe(72 + STACK_GAP);
  });
  test('внизу пусто (встреча, настройки): стопка на линии дока', () => {
    expect(stackLift(0)).toBe(0);
  });
});
