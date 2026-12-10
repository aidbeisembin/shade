// Сторож записи в интерфейсе: что показывает док по событиям ядра. bun test src/shade.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import {
  AUTO_STOP_KEY,
  WATCH_IDLE,
  autoStopLine,
  autoStopReasonText,
  parseReason,
  parseSource,
  readAutoStop,
  reduceWatch,
  rememberAutoStop,
  shownStage,
  startFailureKind,
  type WatchEvent,
  type WatchState,
} from './recording-watch';
import { resetLangForTests } from './lang';

const g = globalThis as unknown as Record<string, unknown>;
beforeEach(() => {
  g.window = { location: { search: '' }, localStorage: undefined, sessionStorage: undefined };
  resetLangForTests('ru');
});
afterEach(() => {
  delete g.window;
});

const run = (events: WatchEvent[], from: WatchState = WATCH_IDLE) => events.reduce(reduceWatch, from);
const ASK: WatchEvent = { type: 'idle-ask', silenceMinutes: 10, stopInMinutes: 5 };

function memoryStore(initial: Record<string, string> = {}) {
  const data = { ...initial };
  return { data, getItem: (k: string) => data[k] ?? null, setItem: (k: string, v: string) => void (data[k] = v) };
}

describe('вопрос «Запись ещё нужна?»', () => {
  test('10 минут тишины: вопрос с порогами из ядра', () => {
    expect(run([ASK]).ask).toEqual({ silenceMinutes: 10, stopInMinutes: 5 });
  });
  test('речь между вопросом и остановкой снимает вопрос', () => {
    expect(run([ASK, { type: 'idle-cleared' }]).ask).toBeNull();
  });
  test('«Продолжить» снимает вопрос, через 10 минут он приходит снова', () => {
    expect(run([ASK, { type: 'idle-cleared' }, ASK]).ask).not.toBeNull();
  });
  test('новая запись начинает без вопроса и потерянных источников', () => {
    expect(run([ASK, { type: 'source-lost', source: 'system' }, { type: 'started' }])).toEqual(WATCH_IDLE);
  });
  test('во время остановки вопрос не появляется', () => {
    expect(run([{ type: 'shutdown', stage: 'stopping_audio' }, ASK]).ask).toBeNull();
  });
});

describe('потерянный источник', () => {
  test('потерян и вернулся', () => {
    const lost = run([{ type: 'source-lost', source: 'microphone' }]);
    expect(lost.lost).toEqual(['microphone']);
    expect(run([{ type: 'source-back', source: 'microphone' }], lost).lost).toEqual([]);
  });
  test('повтор события не дублирует, чужой источник не трогает', () => {
    const s = run([{ type: 'source-lost', source: 'system' }, { type: 'source-lost', source: 'system' }, { type: 'source-back', source: 'microphone' }]);
    expect(s.lost).toEqual(['system']);
  });
  test('незнакомый источник из ядра не принимается', () => {
    expect(parseSource('speaker')).toBeNull();
    expect(parseSource('system')).toBe('system');
  });
});

describe('звук не сохраняется на диск', () => {
  test('отказ записи куска: карточка до конца записи, остановка её снимает', () => {
    const s = run([{ type: 'save-failing' }]);
    expect(s.saveFailing).toBe(true);
    expect(run([{ type: 'shutdown', stage: 'stopping_audio' }], s).saveFailing).toBe(false);
    expect(run([{ type: 'started' }], s).saveFailing).toBe(false);
  });
});

describe('стадии остановки', () => {
  test('остановка в ядре: «Дописываю реплики», затем «Сохраняю»', () => {
    const s1 = run([{ type: 'shutdown', stage: 'stopping_audio' }, { type: 'shutdown', stage: 'processing_transcripts' }]);
    expect(s1.stopStage).toBe('transcribing');
    const s2 = run([{ type: 'shutdown', stage: 'unloading_model' }, { type: 'shutdown', stage: 'finalizing' }], s1);
    expect(s2.stopStage).toBe('saving');
  });
  test('стадия не идёт назад: после «Сохраняю» оригинальное «дописываю» показывается как «Сохраняю»', () => {
    const s = run([{ type: 'shutdown', stage: 'finalizing' }, { type: 'shutdown', stage: 'processing_transcripts' }, { type: 'stopped' }]);
    expect(s.stopStage).toBeNull();
    expect(shownStage('transcribing', s)).toBe('saving');
    expect(shownStage('saved', s)).toBe('saved');
  });
  test('карточка ушла: следующая остановка снова с «Дописываю реплики»', () => {
    const s = run([{ type: 'shutdown', stage: 'finalizing' }, { type: 'stopped' }, { type: 'settled' }]);
    expect(shownStage('transcribing', s)).toBe('transcribing');
  });
  test('остановка снимает вопрос и карточку источника', () => {
    const s = run([ASK, { type: 'source-lost', source: 'system' }, { type: 'shutdown', stage: 'stopping_audio' }]);
    expect([s.ask, s.lost]).toEqual([null, []]);
  });
  test('ядро молчит о стадиях (отказ события): конец записи всё равно снимает остановку', () => {
    expect(run([ASK, { type: 'stopped' }])).toEqual(WATCH_IDLE);
  });
});

describe('автоостановка: причина и пометка встречи', () => {
  test('строка страницы встречи: «Остановлена сама: 15 минут тишины»', () => {
    expect(autoStopLine({ reason: 'silence', minutes: 15, at: 0 })).toBe('Остановлена сама: 15 минут тишины');
    expect(autoStopLine({ reason: 'no-audio', minutes: 15, at: 0 })).toBe('Остановлена сама: звук перестал поступать');
  });
  test('минуты склоняются', () => {
    expect(autoStopReasonText('silence', 21)).toBe('21 минута тишины');
    expect(autoStopReasonText('silence', 2)).toBe('2 минуты тишины');
  });
  test('незнакомая причина из ядра: ошибка устройства, а не пустая карточка', () => {
    expect(parseReason('something-new')).toBe('stream-error');
    expect(parseReason('silence')).toBe('silence');
  });
  test('пометка пишется по папке записи и читается обратно', () => {
    const store = memoryStore();
    rememberAutoStop('/rec/a', { reason: 'silence', minutes: 15, at: 1 }, store);
    expect(readAutoStop('/rec/a', store)).toEqual({ reason: 'silence', minutes: 15, at: 1 });
    expect(readAutoStop('/rec/b', store)).toBeNull();
  });
  test('папка неизвестна: ничего не пишем; хранилище испорчено: читаем как пустое', () => {
    const store = memoryStore({ [AUTO_STOP_KEY]: 'не json' });
    rememberAutoStop(null, { reason: 'silence', minutes: 15, at: 1 }, store);
    expect(store.data[AUTO_STOP_KEY]).toBe('не json');
    expect(readAutoStop('/rec/a', store)).toBeNull();
  });
  test('хранятся последние 300 пометок', () => {
    const store = memoryStore();
    for (let i = 0; i < 305; i++) rememberAutoStop(`/rec/${i}`, { reason: 'silence', minutes: 15, at: i }, store);
    expect(readAutoStop('/rec/0', store)).toBeNull();
    expect(readAutoStop('/rec/304', store)).not.toBeNull();
  });
});

describe('провал старта', () => {
  test('предел ожидания ядра (30 с) отличается от прочих отказов', () => {
    expect(startFailureKind('Recording start timed out after 30s')).toBe('timeout');
    expect(startFailureKind('Failed to start recording: no device')).toBe('other');
    expect(startFailureKind(null)).toBe('other');
  });
});
