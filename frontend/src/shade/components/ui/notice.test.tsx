// Полоса в карточке: видна только с числом, читается вслух, без анимации.
import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { Notice } from './notice';

const html = (percent?: number) => renderToStaticMarkup(<Notice icon="progress" title="Скачиваю модель" hint="54 из 670 МБ" percent={percent} />);

describe('Notice: полоса загрузки', () => {
  test('с числом: полоса с подписью для VoiceOver и своей длиной', () => {
    const out = html(8);
    expect(out).toContain('role="progressbar"');
    expect(out).toContain('aria-label="Скачиваю модель"');
    expect(out).toContain('aria-valuenow="8"');
    expect(out).toContain('scaleX(0.08)');
  });
  test('ноль: пустая полоса, а не её отсутствие', () => {
    expect(html(0)).toContain('scaleX(0)');
  });
  test('без числа полосы нет', () => {
    expect(html()).not.toContain('progressbar');
  });
  // Загрузка идёт минутами: переход на каждое событие копил бы память страницы (22.12.2026, полосы уровня)
  test('полоса без переходов и анимаций', () => {
    const bar = html(8).slice(html(8).indexOf('progressbar'));
    expect(bar).not.toMatch(/transition|animate|shade-ob-bar/);
  });
});
