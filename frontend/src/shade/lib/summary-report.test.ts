import { describe, expect, test } from 'bun:test';
import { lastSummaryError, rememberSummaryError, LAST_ERROR_TTL_MS } from './summary-report';
import { cleanVersion, macosForReport, macosVersion, resetSystemInfo } from './system-info';
import { validatePayload } from './feedback/contract';
import { formatMessage } from '../../../api/feedback';

function memory() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
}

describe('последняя ошибка итогов для отзыва', () => {
  test('запоминается класс, отдаётся в пределах двух недель', () => {
    const s = memory();
    rememberSummaryError('model_missing', 1000, s);
    expect(lastSummaryError(1000 + 60_000, s)).toBe('model_missing');
    expect(lastSummaryError(1000 + LAST_ERROR_TTL_MS + 1, s)).toBeNull();
  });
  test('мусор в хранилище: ничего', () => {
    const s = memory();
    s.setItem('shade.summary.lastError', '{"cls":"/Users/anna","at":1}');
    expect(lastSummaryError(2, s)).toBeNull();
    s.setItem('shade.summary.lastError', 'not json');
    expect(lastSummaryError(2, s)).toBeNull();
  });
});

describe('версия macOS от ядра', () => {
  test('ядро ответило: его версия, один запрос за запуск', async () => {
    resetSystemInfo();
    let n = 0;
    const invoke = async <T,>() => {
      n++;
      return { macos: '15.3.1' } as T;
    };
    expect(await macosVersion(invoke)).toBe('15.3.1');
    expect(await macosVersion(invoke)).toBe('15.3.1');
    expect(n).toBe(1);
  });
  test('ядро не ответило: по строке браузера (вне окна unknown)', async () => {
    resetSystemInfo();
    const fail = async <T,>(): Promise<T> => {
      throw new Error('unknown command');
    };
    expect(await macosForReport(fail)).toBe('unknown');
  });
  test('в отзыв идёт только номер версии', () => {
    expect(cleanVersion('15.3.1')).toBe('15.3.1');
    expect(cleanVersion('26.0')).toBe('26.0');
    expect(cleanVersion('Darwin 24.3.0 (anna-mbp)')).toBeNull();
  });
});

describe('договор отзыва: класс ошибки итогов', () => {
  const base = { rating: 4, text: 'Не подводит итоги', appVersion: '0.5.0-beta.6', macos: '15.3.1', locale: 'ru' };
  test('класс проходит и виден в сообщении', () => {
    const v = validatePayload({ ...base, summaryError: 'model_missing' });
    expect(v.ok).toBe(true);
    if (v.ok) expect(formatMessage(v.value)).toBe('Shade · ★★★★☆ 4/5\n\nНе подводит итоги\n\nShade 0.5.0-beta.6 · macOS 15.3.1 · ru · итоги: model_missing');
  });
  test('без класса как раньше (старые версии приложения)', () => {
    const v = validatePayload(base);
    expect(v.ok && formatMessage(v.value)).toBe('Shade · ★★★★☆ 4/5\n\nНе подводит итоги\n\nShade 0.5.0-beta.6 · macOS 15.3.1 · ru');
  });
  test('сырая строка вместо класса не проходит', () => {
    expect(validatePayload({ ...base, summaryError: 'Model file not found: /Users/anna' })).toEqual({ ok: false, field: 'summaryError' });
  });
});
