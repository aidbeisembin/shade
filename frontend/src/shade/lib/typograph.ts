// Неразрывные пробелы в коротких текстах интерфейса (строки настроек, подписи): предлог, союз
// или короткое слово не остаётся в конце строки, число не отрывается от единицы, «же», «бы», «ли»
// и тире-дефис не уходят в начало следующей строки. Решение владельца 04.12.2026 (чистка настроек).
//
// Тексты в strings.ts хранятся с обычными пробелами (их удобно править и искать), пробелы
// расставляются при показе: typo(t('key')). Длина строки от этого не меняется.
import { getLang, type Lang } from './lang';

export const NBSP = ' ';

/** После этих слов пробел неразрывный: всё из одной-двух букв и частые трёхбуквенные. */
const RU_SHORT = /^(?:[а-яё]{1,2}|для|без|при|про|над|под|или|что|как|все|всё|это|чем|где|раз|уже|ещё|его|её|их)$/i;
const EN_SHORT = /^(?:[a-z]{1,3}|with|from|into|your|this|that|when)$/i;
/** Эти слова держатся за предыдущее. */
const RU_TAIL = /^(?:же|бы|ли|б|ж)[,.:;!?]?$/i;
/** Тире и дефис между словами (« - ») держатся за слово слева. */
const DASH = /^[-–—]$/;
/** Число (1 019, 10, 3,5): держится за следующее слово («547 МБ», «10 минут»). */
const NUMBER = /^\d[\d.,]*$/;
/** Знаки до слова, которые не мешают узнать его: кавычки, скобки. */
const LEAD = /^[«“"'(\[]+/;

function bindsForward(word: string, lang: Lang): boolean {
  const bare = word.replace(LEAD, '');
  // Слово с точкой или запятой на конце закончило фразу: держать его не за что
  if (/[,.:;!?)»”]$/.test(bare)) return false;
  if (NUMBER.test(bare)) return true;
  // «же», «бы», «ли» держатся за слово слева, а не справа
  if (lang === 'ru') return RU_SHORT.test(bare) && !RU_TAIL.test(bare);
  return EN_SHORT.test(bare);
}

function bindsBackward(word: string, lang: Lang): boolean {
  return DASH.test(word) || (lang === 'ru' && RU_TAIL.test(word));
}

/** Текст с неразрывными пробелами для языка `lang`. Обычные пробелы между прочими словами остаются. */
export function nbsp(text: string, lang: Lang): string {
  if (!text) return text;
  const words = text.split(' ');
  let out = words[0];
  for (let i = 1; i < words.length; i++) {
    const prev = words[i - 1];
    const next = words[i];
    // Пустой кусок: два пробела подряд, оставляем как было
    const join = prev && next && (bindsForward(prev, lang) || bindsBackward(next, lang)) ? NBSP : ' ';
    out += join + next;
  }
  return out;
}

/** То же на текущем языке интерфейса. */
export function typo(text: string): string {
  return nbsp(text, getLang());
}
