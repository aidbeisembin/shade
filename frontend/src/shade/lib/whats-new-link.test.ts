// Ссылка «Что нового» в карточке обновления. Запуск: bun test src/shade (pnpm test).
import { describe, expect, test } from 'bun:test';
import { hasReleasePage, versionSlug, whatsNewUrl } from './whats-new-link';

describe('ссылка «Что нового»', () => {
  test('версия как на лендинге', () => {
    expect(versionSlug('0.5.0-beta.6')).toBe('0-5-0-beta-6');
    expect(versionSlug('0.5.0-beta.10')).toBe('0-5-0-beta-10');
  });
  test('русский и английский адрес', () => {
    expect(whatsNewUrl('0.5.0-beta.6', 'ru')).toBe('https://aidbeisembin.com/shade/whats-new/0-5-0-beta-6');
    expect(whatsNewUrl('0.5.0-beta.6', 'en')).toBe('https://aidbeisembin.com/shade/en/whats-new/0-5-0-beta-6');
    expect(whatsNewUrl('0.5.0-beta.6', null)).toBe('https://aidbeisembin.com/shade/en/whats-new/0-5-0-beta-6');
  });
  test('у ранней версии страницы выпуска нет', () => {
    expect(['0.5.0-beta.6.23', '0.5.1-early.23'].map(hasReleasePage)).toEqual([false, false]);
    expect(['0.5.0-beta.6', '0.5.0-beta.10', '0.5.0', '1.0.0-rc.1'].map(hasReleasePage)).toEqual([true, true, true, true]);
  });
});
