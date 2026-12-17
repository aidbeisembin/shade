// Неразрывные пробелы (lib/typograph.ts): предлоги и короткие слова, числа, «же», тире. bun test src/shade.
import { describe, expect, test } from 'bun:test';
import { NBSP, nbsp } from './typograph';

const show = (s: string) => s.replaceAll(NBSP, '_');

describe('русский', () => {
  test('предлог и союз держатся за следующее слово', () => {
    expect(show(nbsp('Модель для русской речи и встреч в офисе', 'ru'))).toBe('Модель для_русской речи и_встреч в_офисе');
  });
  test('несколько коротких слов подряд', () => {
    expect(show(nbsp('Шлёт и в Shade', 'ru'))).toBe('Шлёт и_в_Shade');
  });
  test('число держится за единицу', () => {
    expect(show(nbsp('Нужно скачать 547 МБ', 'ru'))).toBe('Нужно скачать 547_МБ');
    expect(show(nbsp('После записи от 10 минут', 'ru'))).toBe('После записи от_10_минут');
  });
  test('«же», «бы», «ли» и тире держатся за слово слева', () => {
    expect(show(nbsp('Понадобится снова - скачается заново', 'ru'))).toBe('Понадобится снова_- скачается заново');
    expect(show(nbsp('Так же быстро', 'ru'))).toBe('Так_же быстро');
  });
  test('слово с запятой или точкой на конце не держит следующее', () => {
    expect(show(nbsp('Модель NVIDIA, на фоне музыки', 'ru'))).toBe('Модель NVIDIA, на_фоне музыки');
    expect(show(nbsp('Встречи. А потом', 'ru'))).toBe('Встречи. А_потом');
  });
  test('кавычка перед коротким словом не мешает', () => {
    expect(show(nbsp('кнопка «В корзину»', 'ru'))).toBe('кнопка «В_корзину»');
  });
  test('длинные слова не трогаются, длина текста та же', () => {
    const s = 'Микрофон компьютера записывает голоса';
    expect(nbsp(s, 'ru')).toBe(s);
    const long = 'Имена, термины и названия продуктов через запятую';
    expect(nbsp(long, 'ru').length).toBe(long.length);
  });
  test('пустая строка и двойной пробел', () => {
    expect(nbsp('', 'ru')).toBe('');
    expect(show(nbsp('a  b', 'ru'))).toBe('a  b');
  });
});

describe('английский', () => {
  test('артикль и предлог держатся за слово', () => {
    expect(show(nbsp('Sends a short note to the team', 'en'))).toBe('Sends a_short note to_the_team');
  });
  test('число и единица', () => {
    expect(show(nbsp('Download 547 MB', 'en'))).toBe('Download 547_MB');
  });
  test('«же» в английском не узнаётся', () => {
    expect(nbsp('see же', 'en')).toBe('see_же'.replace('_', NBSP));
  });
});
