import { afterEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CALL_APP_IDS, callApp, failedHint, muteLabel, offerTitle } from './calls';
import { resetLangForTests } from './lang';

afterEach(() => resetLangForTests());

describe('созвоны: имена программ', () => {
  test('у каждой программы из списка ядра есть имя, лишних нет', () => {
    const rust = readFileSync(join(import.meta.dir, '../../../src-tauri/src/call_detect/apps.rs'), 'utf8');
    const ids = [...rust.matchAll(/\b(?:calls|chromium|other)\("([a-z]+)"/g)].map((m) => m[1]);
    expect(ids.length).toBeGreaterThan(15);
    expect([...new Set(ids)].sort()).toEqual([...CALL_APP_IDS].sort());
  });

  test('русские названия склоняются, остальные нет', () => {
    expect(offerTitle('zoom')).toBe('Созвон в Zoom');
    expect(offerTitle('telemost')).toBe('Созвон в Телемосте');
    expect(offerTitle('yandex')).toBe('Созвон в Яндекс Браузере');
    expect(muteLabel('yandex')).toBe('Не спрашивать для Яндекс Браузера');
    expect(callApp('telemost')).toBe('Телемост');
  });

  test('по-английски', () => {
    resetLangForTests('en');
    expect(offerTitle('telemost')).toBe('Call in Telemost');
    expect(muteLabel('zoom')).toBe('Don’t ask for Zoom');
  });

  test('причина отказа: известная своими словами, незнакомая общими', () => {
    expect(failedHint('no-model')).toBe('Модель распознавания не скачана');
    expect(failedHint('timeout')).toBe('Причина в окне Shade');
  });
});
