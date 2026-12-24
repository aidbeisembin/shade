// Загрузка моделей: карточка оригинала (toast.custom) превращается в обычную карточку угла.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import * as React from 'react';
import { downloadOf, downloadView, type ModelDownload } from './download-view';
import { corner } from './corner';
import { resetLangForTests } from './lang';
import { shadeToast } from './toasts';

const Original = (_: { download: unknown; onDismiss?: () => void }) => null;
const base: ModelDownload = { displayName: 'Transcription Model (Parakeet)', downloadedMb: 54.4, totalMb: 670, status: 'downloading' };
const g = globalThis as unknown as Record<string, unknown>;

beforeEach(() => {
  g.window = { location: { search: '' }, localStorage: undefined, sessionStorage: undefined };
  resetLangForTests('ru');
});
afterEach(() => {
  delete g.window;
});

describe('downloadOf: узнаёт карточку загрузки', () => {
  test('элемент с props.download', () => {
    let closed = 0;
    const found = downloadOf(<Original download={base} onDismiss={() => void closed++} />);
    expect(found?.download).toEqual(base);
    found?.onDismiss?.();
    expect(closed).toBe(1);
  });
  test('чужая разметка, строка, пусто, другой вид данных: показывается как есть', () => {
    for (const node of [<p key="p">x</p>, 'текст', null, <Original key="o" download={{ displayName: 'x' }} />, <Original key="n" download={null} />]) {
      expect(downloadOf(node)).toBeNull();
    }
  });
});

describe('downloadView: язык интерфейса и вид угла', () => {
  test('идёт: крутилка, что качается, сколько из скольких, полоса', () => {
    expect(downloadView(base)).toEqual({ icon: 'progress', title: 'Скачиваю модель', hint: '54 из 670 МБ', percent: 8 });
    expect(downloadView({ ...base, displayName: 'Summary Model (gemma3:1b)' }).title).toBe('Скачиваю модель итогов');
  });
  test('размер неизвестен: без «0 из 0» и без полосы; скачано больше размера: не больше целого', () => {
    const unknown = downloadView({ ...base, totalMb: 0 });
    expect([unknown.hint, unknown.percent]).toEqual([undefined, undefined]);
    const over = downloadView({ ...base, downloadedMb: 700 });
    expect([over.hint, over.percent]).toEqual(['670 из 670 МБ', 100]);
  });
  test('число из ядра битое: полоса от нуля, а не пустая карточка', () => {
    for (const downloadedMb of [Number.NaN, -5]) expect(downloadView({ ...base, downloadedMb }).percent).toBe(0);
  });
  test('полоса только пока качается', () => {
    for (const status of ['completed', 'cancelled', 'error'] as const) expect(downloadView({ ...base, status }).percent).toBeUndefined();
  });
  test('готово и остановлено', () => {
    expect(downloadView({ ...base, status: 'completed' })).toEqual({ icon: 'done', title: 'Модель скачана' });
    expect(downloadView({ ...base, status: 'cancelled' }).icon).toBe('info');
  });
  test('ошибка: что сделать; текст ядра целиком в подсказке', () => {
    const v = downloadView({ ...base, status: 'error', error: 'Network error - Check your internet connection' });
    expect([v.role, v.title, v.hint, v.hintTitle]).toEqual([
      'alert',
      'Модель не скачалась',
      'Проверьте интернет',
      'Network error - Check your internet connection',
    ]);
    expect(downloadView({ ...base, status: 'error', error: 'Storage error - Check available disk space' }).hint).toBe('Проверьте место на диске');
    expect(downloadView({ ...base, status: 'error', error: 'panic at main.rs' }).hint).toBe('Попробуйте ещё раз в настройках');
    expect(downloadView({ ...base, status: 'error' }).hint).toBe('Попробуйте ещё раз в настройках');
  });
  test('английский: без кириллицы', () => {
    resetLangForTests('en');
    for (const status of ['downloading', 'completed', 'error', 'cancelled'] as const) {
      const v = downloadView({ ...base, status });
      expect(`${v.title} ${v.hint ?? ''}`).not.toMatch(/[А-Яа-яё]/);
    }
  });
});

describe('крестик и срок: «скрыть» только во время загрузки', () => {
  const show = (status: ModelDownload['status'], onDismiss: () => void) =>
    shadeToast.custom((() => <Original download={{ ...base, status }} onDismiss={onDismiss} />) as never, { id: 'download-parakeet', duration: status === 'downloading' ? Infinity : 3000 });

  test('закрыли идущую: оригинал узнаёт и больше её не показывает', () => {
    corner.reset();
    let hidden = 0;
    show('downloading', () => void hidden++);
    corner.dismiss('download-parakeet');
    expect(hidden).toBe(1);
  });
  test('скачалась и ушла по сроку: следующая загрузка той же модели снова видна', () => {
    corner.reset();
    let hidden = 0;
    show('downloading', () => void hidden++);
    show('completed', () => void hidden++);
    expect(corner.getSnapshot()).toHaveLength(1);
    corner.dismiss('download-parakeet');
    expect(hidden).toBe(0);
  });
});
