// Ширина угла и когда он поднимается над доком записи: bun test src/shade (pnpm test).
import { describe, expect, test } from 'bun:test';
import { CORNER_MIN, CORNER_WIDTH, cornerLayout, cornerVisibleTop, SIDE_GAP, STACK_GAP, TOAST_EDGE, TOP_OFFSET, TOP_WIDTH, topNoticeLayout, topReserve, WINDOW_RAIL } from './notice-stack';

// Колонка 0..R, свободное место справа от содержимого дока: R - 16 - (right + 24)
const R = 1200;
const rightFor = (free: number) => R - TOAST_EDGE - SIDE_GAP - free;

describe('cornerLayout: в углу, до места сбоку от дока; меньше CORNER_MIN - подъём', () => {
  test('ширина угла до 500 px (самая длинная строка с кнопкой), не уже 360 px сбоку', () => {
    expect(CORNER_WIDTH).toBe(500);
    expect(CORNER_MIN).toBe(360);
  });
  test('пустой док: полная ширина, низ на линии дока', () => {
    expect(cornerLayout(R, R, [])).toEqual({ width: CORNER_WIDTH, lift: false });
  });
  test('сбоку больше 500: 500, рядом с доком', () => {
    expect(cornerLayout(R, R, [rightFor(CORNER_WIDTH + 200)])).toEqual({ width: CORNER_WIDTH, lift: false });
  });
  test('сбоку 420: сужается до 420 и стоит рядом, в кнопку не упирается', () => {
    const r = cornerLayout(R, R, [rightFor(420)]);
    expect(r).toEqual({ width: 420, lift: false });
    // левый край угла правее содержимого дока с зазором
    expect(R - TOAST_EDGE - r.width).toBeGreaterThanOrEqual(rightFor(420) + SIDE_GAP);
  });
  test('сбоку ровно CORNER_MIN: ещё рядом; на 1 px меньше - над доком во всю ширину', () => {
    expect(cornerLayout(R, R, [rightFor(CORNER_MIN)])).toEqual({ width: CORNER_MIN, lift: false });
    expect(cornerLayout(R, R, [rightFor(CORNER_MIN - 1)])).toEqual({ width: CORNER_WIDTH, lift: true });
  });
  test('окно 1100 (колонка 1004) и кнопка записи 104 px: рядом с кнопкой, 410 px', () => {
    const col = 1004;
    expect(cornerLayout(col, col, [col / 2 + 52])).toEqual({ width: 410, lift: false });
  });
  test('широкое окно (колонка 1400) и кнопка записи: рядом, 500 px', () => {
    const col = 1400;
    expect(cornerLayout(col, col, [col / 2 + 52])).toEqual({ width: CORNER_WIDTH, lift: false });
  });
  test('капсула записи или итог в доке (широкая строка): над доком', () => {
    const col = 1004;
    expect(cornerLayout(col, col, [col / 2 + 52, col / 2 + 260])).toEqual({ width: CORNER_WIDTH, lift: true });
  });
  test('окно 640 (колонка 544) и кнопка записи: над доком, ширина колонки без полей', () => {
    expect(cornerLayout(544, 544, [272 + 52])).toEqual({ width: 500, lift: true });
  });
  test('узкая колонка 420: угол во всю колонку без полей; сбоку места нет - над доком', () => {
    expect(cornerLayout(420, 420, [300])).toEqual({ width: 388, lift: true });
  });
  test('свободное место дробное: ширина целая, вниз', () => {
    expect(cornerLayout(R, R, [rightFor(420.6)]).width).toBe(420);
  });
});

// Карточка обновления сверху по центру окна (TopNotice, решение владельца 10.12.2026)
describe('topNoticeLayout: сверху по центру, мимо светофора', () => {
  // Светофор в колонке 72 px слева (docs/ui/frame.md), кнопка записи внизу по центру колонки
  const DOCK_TOP_FROM_BOTTOM = 28 + 104; // низ дока 28 px, кнопка с ореолом 104 px
  const CARD_H_NARROW = 124; // узкая карточка: строка текста и строка действия (16 + 40 + 12 + 40 + 16)
  test('минимальная ширина 640: 464 px, левый край правее колонки со светофором, по центру', () => {
    const r = topNoticeLayout(640);
    expect(r.width).toBe(464);
    expect(r.left).toBeGreaterThanOrEqual(WINDOW_RAIL + TOAST_EDGE);
    expect(r.left + r.width).toBeLessThanOrEqual(640 - (WINDOW_RAIL + TOAST_EDGE));
    expect(r.left * 2 + r.width).toBe(640);
  });
  test('окно 1100 и шире: 620 px по центру окна (две кнопки и полная версия в одну строку)', () => {
    expect(TOP_WIDTH).toBe(620);
    for (const vw of [1100, 1300, 1920]) {
      const r = topNoticeLayout(vw);
      expect(r.width).toBe(TOP_WIDTH);
      expect(Math.abs(r.left * 2 + r.width - vw)).toBeLessThanOrEqual(1);
    }
  });
  test('высота 520 (минимум): карточка далеко над кнопкой записи', () => {
    const cardBottom = TOP_OFFSET + CARD_H_NARROW;
    expect(cardBottom + STACK_GAP).toBeLessThan(520 - DOCK_TOP_FROM_BOTTOM);
  });
  test('вместе с углом: угол даже раскрытый не выше низа карточки с зазором', () => {
    for (const h of [72, CARD_H_NARROW]) {
      expect(cornerVisibleTop(topReserve(h))).toBeGreaterThanOrEqual(TOP_OFFSET + h + STACK_GAP);
    }
  });
  test('карточки сверху нет: угол как раньше', () => {
    expect(topReserve(0)).toBe(0);
  });
});
