// Первый запуск: показы проигрываются один раз, тексты не называют слово, которого нет на кнопке записи.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { resetLangForTests } from '@/shade/lib/lang';
import { t } from '@/shade/strings';
import { Segmented } from '@/shade/components/settings/kit';
import { HelloStep } from './HelloStep';

const css = readFileSync(join(import.meta.dir, '../../styles/globals.css'), 'utf8');

beforeEach(() => resetLangForTests('ru'));
afterEach(() => resetLangForTests('ru'));

describe('Показы первого запуска', () => {
  test('ни одной бесконечной анимации', () => {
    const endless = css.split('\n').filter((line) => /animation:.*shade-ob-.*\binfinite\b/.test(line));
    expect(endless).toEqual([]);
  });

  test('показ начинается и кончается итоговым кадром: капсула и итоги видны', () => {
    for (const name of ['shade-ob-demo-cap', 'shade-ob-demo-sum']) {
      const start = css.indexOf(`@keyframes ${name} {`);
      const frames = css.slice(start, css.indexOf('\n}\n', start));
      const opacities = [...frames.matchAll(/opacity: ([\d.]+)/g)].map((m) => Number(m[1]));
      expect(opacities[0]).toBe(1);
      expect(opacities[opacities.length - 1]).toBe(1);
    }
  });

  test('первый кадр в разметке: таймер 00:04 и «Итоги»', () => {
    const html = renderToStaticMarkup(<HelloStep ready busy={false} onStart={() => {}} />);
    expect(html).toContain('00:04');
    expect(html).toContain(t('obDemoSummary'));
  });
});

test('на кнопке записи нет слова, поэтому тексты его не называют', () => {
  for (const lang of ['ru', 'en'] as const) {
    resetLangForTests(lang);
    for (const key of ['obHelloLine', 'noMeetingsHint'] as const) {
      expect(t(key)).not.toContain(lang === 'ru' ? '«Записать»' : '“Record”');
    }
  }
});

describe('Таблетки выбора', () => {
  const options = [
    { value: 'ru', label: 'Русский' },
    { value: 'en', label: 'English' },
  ] as const;
  const tabs = (value: 'ru' | 'en' | null) =>
    [...renderToStaticMarkup(<Segmented label="Язык" value={value} options={options} onChange={() => {}} />).matchAll(/tabindex="(-?\d)"/g)].map((m) => m[1]);

  test('с клавиатуры доступен выбранный пункт', () => expect(tabs('en')).toEqual(['-1', '0']));
  test('ничего не выбрано (записан другой язык): доступен первый', () => expect(tabs(null)).toEqual(['0', '-1']));
});
