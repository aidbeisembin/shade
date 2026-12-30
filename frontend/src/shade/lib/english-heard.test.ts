import { beforeEach, describe, expect, it } from 'bun:test';
import {
  afterMeeting,
  isAutoRerecognizing,
  resetEnglishForTest,
  runAfterMeeting,
  setEnglishEnv,
  missedShare,
  shouldSwitch,
  silentForeign,
  type EnglishCard,
  type EnglishDeps,
  type EnglishEnv,
  type EnglishTally,
  type SummaryKind,
} from './english-heard';
import type { CurrentSpeech } from './speech-switch';

const GIGAAM: CurrentSpeech = { provider: 'gigaam', model: 'gigaam-v3-e2e-rnnt', language: 'ru' };
const RU_EN: CurrentSpeech = { provider: 'localWhisper', model: 'large-v3-turbo-q5_0', language: 'ru-en' };

const HEARD: EnglishTally = { en_seconds: 240, ru_seconds: 600, unsure_seconds: 10, en_chunks: 20, judged_chunks: 140, guard_ready: true, heard: true };

/** Запись, которую тест начинает и останавливает. */
function recorder() {
  let on = false;
  let waiters: (() => void)[] = [];
  return {
    start: () => (on = true),
    stop: () => {
      on = false;
      waiters.forEach((w) => w());
      waiters = [];
    },
    waitIdle: async (onWait: () => void) => {
      if (!on) return;
      onWait();
      await new Promise<void>((r) => waiters.push(r));
    },
  };
}

function world(start: CurrentSpeech = GIGAAM, over: Partial<EnglishDeps> = {}, summary: SummaryKind = 'none') {
  const current = { ...start };
  const cards: EnglishCard[] = [];
  const calls: string[] = [];
  const replaced: string[] = [];
  const rec = recorder();
  let stale: ((why: 'rerecognized' | 'trashed') => void) | null = null;
  let unwatched = 0;
  let hidden = 0;
  const env: EnglishEnv = { current: () => current };
  const deps: EnglishDeps = {
    ready: async () => true,
    obtain: async (spec) => {
      calls.push(`obtain ${spec.model}`);
      return true;
    },
    waitIdle: rec.waitIdle,
    rerecognize: async (a) => {
      calls.push(`rerec ${a.meetingId} ${a.provider}/${a.model} ${a.language}`);
      expect(isAutoRerecognizing(a.meetingId)).toBe(true);
      return { ok: true };
    },
    cancel: async () => {
      calls.push('cancel');
    },
    restore: async (id) => {
      calls.push(`restore ${id}`);
    },
    summaryKind: async () => summary,
    rebuildSummary: async (id) => {
      calls.push(`summary ${id}`);
    },
    offerSummary: (id) => calls.push(`offer ${id}`),
    watchStale: (_id, onStale) => {
      stale = onStale;
      return () => unwatched++;
    },
    show: (c) => cards.push(c),
    hide: () => hidden++,
    replaced: (id) => replaced.push(id),
    log: () => undefined,
    ...over,
  };
  return {
    env,
    deps,
    cards,
    calls,
    replaced,
    rec,
    current: () => current,
    stale: (why: 'rerecognized' | 'trashed' = 'rerecognized') => stale?.(why),
    unwatched: () => unwatched,
    hidden: () => hidden,
  };
}

const last = (cards: EnglishCard[]) => cards[cards.length - 1];
const kinds = (cards: EnglishCard[]) => cards.map((c) => c.kind + ('step' in c ? `:${c.step}` : ''));
const tick = () => new Promise((r) => setTimeout(r, 0));
const clickRevert = async (cards: EnglishCard[]) => {
  const done = last(cards);
  if (done.kind === 'done') done.revert();
  await tick();
};

beforeEach(() => resetEnglishForTest());

describe('«Услышан английский»: когда переходить', () => {
  it('нужны работавший определитель, порог ядра и вариант «Русский» (GigaAM)', () => {
    expect(shouldSwitch(HEARD, 'ru')).toBe(true);
    expect(shouldSwitch({ ...HEARD, heard: false }, 'ru')).toBe(false);
    expect(shouldSwitch({ ...HEARD, guard_ready: false }, 'ru')).toBe(false);
    expect(shouldSwitch(null, 'ru')).toBe(false);
    // Английский уже распознаётся или выбор человека: не трогаем
    expect(shouldSwitch(HEARD, 'ru-en')).toBe(false);
    expect(shouldSwitch(HEARD, 'en')).toBe(false);
    expect(shouldSwitch(HEARD, 'ru-terms')).toBe(false);
    expect(shouldSwitch(HEARD, 'other')).toBe(false);
    expect(shouldSwitch(HEARD, null)).toBe(false);
  });

  it('английский не услышан или выбран «Русский и английский»: ничего не происходит, карточки нет', async () => {
    const w = world();
    expect(await afterMeeting('m1', '/f', { ...HEARD, heard: false }, w.env, w.deps)).toBe('skip');
    const ruEn = world(RU_EN);
    expect(await afterMeeting('m1', '/f', HEARD, ruEn.env, ruEn.deps)).toBe('skip');
    expect([...w.cards, ...ruEn.cards]).toEqual([]);
    expect([...w.calls, ...ruEn.calls]).toEqual([]);
  });
});

describe('«Услышан английский»: перераспознавание одной встречи', () => {
  it('докачать Turbo, распознать встречу в ru-en, движок остаётся GigaAM, одна карточка с «Вернуть»', async () => {
    const w = world();
    expect(await afterMeeting('m1', '/f', HEARD, w.env, w.deps)).toBe('done');
    expect(w.calls).toEqual(['obtain large-v3-turbo-q5_0', 'rerec m1 localWhisper/large-v3-turbo-q5_0 ru-en']);
    expect(w.current()).toEqual(GIGAAM);
    expect(kinds(w.cards)).toEqual(['working:download', 'working:rerec', 'done']);
    expect(w.replaced).toEqual(['m1']);
    expect(isAutoRerecognizing('m1')).toBe(false);
  });

  it('нет сети: карточка с «Повторить», текст GigaAM не тронут; повтор доводит до конца', async () => {
    let online = false;
    const w = world(GIGAAM, { obtain: async () => online });
    expect(await afterMeeting('m1', '/f', HEARD, w.env, w.deps)).toBe('offline');
    const card = last(w.cards);
    expect(card.kind === 'failed' && card.reason).toBe('offline');
    expect(w.calls).toEqual([]);
    online = true;
    if (card.kind === 'failed') card.retry();
    await tick();
    expect(last(w.cards).kind).toBe('done');
    expect(w.current()).toEqual(GIGAAM);
  });

  it('ядро не распознало (ошибка события или отказ команды): «Повторить», текст GigaAM остаётся', async () => {
    const w = world(GIGAAM, { rerecognize: async () => ({ ok: false, error: 'boom' }) });
    expect(await afterMeeting('m1', '/f', HEARD, w.env, w.deps)).toBe('error');
    const card = last(w.cards);
    expect(card.kind === 'failed' && card.reason).toBe('error');
    expect(isAutoRerecognizing('m1')).toBe(false);
    expect(w.replaced).toEqual([]);

    const thrown = world(GIGAAM, { rerecognize: async () => Promise.reject(new Error('busy')) });
    expect(await afterMeeting('m1', '/f', HEARD, thrown.env, thrown.deps)).toBe('error');
  });
});

describe('«Услышан английский»: запись', () => {
  it('новая запись началась, пока качалась Turbo: перераспознавание ждёт её конца', async () => {
    let downloaded: (v: boolean) => void = () => undefined;
    const w = world(GIGAAM, {
      obtain: () => new Promise<boolean>((r) => (downloaded = r)),
    });
    const run = afterMeeting('m1', '/f', HEARD, w.env, w.deps);
    await tick();
    w.rec.start();
    downloaded(true);
    await tick();
    expect(w.calls.some((c) => c.startsWith('rerec'))).toBe(false);
    expect(kinds(w.cards)).toEqual(['working:download', 'working:wait']);
    w.rec.stop();
    expect(await run).toBe('done');
    expect(w.calls).toEqual(['rerec m1 localWhisper/large-v3-turbo-q5_0 ru-en']);
    expect(kinds(w.cards)).toEqual(['working:download', 'working:wait', 'working:rerec', 'done']);
  });

  it('«Повторить» во время записи: ждёт её конца', async () => {
    let online = false;
    const w = world(GIGAAM, { obtain: async () => online });
    await afterMeeting('m1', '/f', HEARD, w.env, w.deps);
    const card = last(w.cards);
    online = true;
    w.rec.start();
    if (card.kind === 'failed') card.retry();
    await tick();
    expect(w.calls).toEqual([]);
    expect(last(w.cards)).toEqual({ kind: 'working', step: 'wait' });
    w.rec.stop();
    await tick();
    await tick();
    expect(w.calls).toEqual(['rerec m1 localWhisper/large-v3-turbo-q5_0 ru-en']);
    expect(last(w.cards).kind).toBe('done');
  });
});

describe('«Услышан английский»: итоги', () => {
  it('итогов нет: ничего не собирается и не предлагается', async () => {
    const w = world(GIGAAM, {}, 'none');
    await afterMeeting('m1', '/f', HEARD, w.env, w.deps);
    expect(w.calls.filter((c) => c.startsWith('summary') || c.startsWith('offer'))).toEqual([]);
  });

  it('итоги собраны ядром и не правлены: пересобираются после перехода и после «Вернуть»', async () => {
    const w = world(GIGAAM, {}, 'auto');
    await afterMeeting('m1', '/f', HEARD, w.env, w.deps);
    expect(w.calls).toContain('summary m1');
    await clickRevert(w.cards);
    expect(w.calls.filter((c) => c === 'summary m1').length).toBe(2);
    expect(w.calls.some((c) => c.startsWith('offer'))).toBe(false);
  });

  it('итоги правлены или не понять: не трогаем, предлагаем «Обновить итоги»', async () => {
    const w = world(GIGAAM, {}, 'keep');
    await afterMeeting('m1', '/f', HEARD, w.env, w.deps);
    await clickRevert(w.cards);
    expect(w.calls.filter((c) => c.startsWith('offer'))).toEqual(['offer m1', 'offer m1']);
    expect(w.calls.some((c) => c.startsWith('summary'))).toBe(false);
  });

  it('пересборка не запустилась или итоги не прочитались: предложение, карточка всё равно «готово»', async () => {
    const failed = world(GIGAAM, { rebuildSummary: async () => Promise.reject(new Error('model not configured')) }, 'auto');
    expect(await afterMeeting('m1', '/f', HEARD, failed.env, failed.deps)).toBe('done');
    expect(failed.calls).toContain('offer m1');
    const unread = world(GIGAAM, { summaryKind: async () => Promise.reject(new Error('db')) });
    expect(await afterMeeting('m1', '/f', HEARD, unread.env, unread.deps)).toBe('done');
    expect(unread.calls).toContain('offer m1');
  });
});

describe('«Услышан английский»: «Вернуть»', () => {
  it('прежний текст из файла, движок не трогаем, страница встречи перечитывает', async () => {
    const w = world();
    await afterMeeting('m1', '/f', HEARD, w.env, w.deps);
    await clickRevert(w.cards);
    expect(w.calls).toContain('restore m1');
    expect(w.replaced).toEqual(['m1', 'm1']);
    expect(w.current()).toEqual(GIGAAM);
    expect(last(w.cards).kind).toBe('reverted');
    expect(w.unwatched()).toBe(1);
  });

  it('файла прежнего текста нет: карточка ошибки', async () => {
    const w = world(GIGAAM, { restore: async () => Promise.reject(new Error('no previous transcript')) });
    await afterMeeting('m1', '/f', HEARD, w.env, w.deps);
    await clickRevert(w.cards);
    expect(last(w.cards).kind).toBe('revert-failed');
    expect(w.replaced).toEqual(['m1']);
  });

  it('текст встречи заменили ещё раз (ручное «Распознать заново») или встреча в корзине: карточка снята, «Вернуть» ничего не делает', async () => {
    const w = world();
    await afterMeeting('m1', '/f', HEARD, w.env, w.deps);
    const done = last(w.cards);
    w.stale('rerecognized');
    expect(w.hidden()).toBe(1);
    expect(w.unwatched()).toBe(1);
    // Нажатие успело до снятия карточки: прежний файл уже другой, не возвращаем
    if (done.kind === 'done') done.revert();
    await tick();
    expect(w.calls).not.toContain('restore m1');
  });

  it('новый переход снимает слежку прежнего: карточка одна', async () => {
    const w = world();
    await afterMeeting('m1', '/f', HEARD, w.env, w.deps);
    await afterMeeting('m2', '/f', HEARD, w.env, w.deps);
    expect(w.unwatched()).toBe(1);
  });
});

describe('«Услышан английский»: очередь', () => {
  it('встречи по одной; нет настроек распознавания (SpeechKeeper не смонтирован): пропуск', async () => {
    const w = world();
    await runAfterMeeting('m0', '/f', HEARD, w.deps);
    expect(w.calls).toEqual([]);

    const order: string[] = [];
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    const q = world(GIGAAM, {
      rerecognize: async (a) => {
        order.push(`start ${a.meetingId}`);
        if (a.meetingId === 'm1') await gate;
        order.push(`end ${a.meetingId}`);
        return { ok: true };
      },
    });
    setEnglishEnv(q.env);
    const first = runAfterMeeting('m1', '/f', HEARD, q.deps);
    const second = runAfterMeeting('m2', '/f', HEARD, q.deps);
    await tick();
    expect(order).toEqual(['start m1']);
    release();
    await first;
    await second;
    expect(order).toEqual(['start m1', 'end m1', 'start m2', 'end m2']);
  });
});

describe('запись без единого слова на GigaAM: говорили не на русском (владелец 28.12.2026)', () => {
  const base = { provider: 'gigaam', speechSeconds: 40, chunks: 6, failed: false };
  it('когда это другой язык, а не шум', () => {
    expect(silentForeign(base)).toBe(true);
    expect(silentForeign({ ...base, speechSeconds: 7.9 })).toBe(false); // кашель, пара слов
    expect(silentForeign({ ...base, speechSeconds: null, chunks: 3 })).toBe(true);
    expect(silentForeign({ ...base, speechSeconds: null, chunks: 2 })).toBe(false);
    expect(silentForeign({ ...base, chunks: 0 })).toBe(false); // детектор молчал
    expect(silentForeign({ ...base, failed: true })).toBe(false); // нет модели или сбой: своя карточка
    expect(silentForeign({ ...base, provider: 'localWhisper' })).toBe(false);
    expect(silentForeign({ ...base, provider: null })).toBe(false);
  });
  it('Turbo скачана: распознаётся в ru-en, счёт определителя не нужен, «Вернуть» нет', async () => {
    const w = world(GIGAAM, { rerecognize: async () => ({ ok: true }) });
    expect(await afterMeeting('m1', '/f', null, w.env, w.deps, true)).toBe('done');
    expect(kinds(w.cards)).toEqual(['working:download', 'working:rerec', 'recognized']);
    expect(w.replaced).toEqual(['m1']);
  });
  it('модель сменили посреди записи: всё равно распознаётся', async () => {
    const w = world(RU_EN);
    expect(await afterMeeting('m1', '/f', null, w.env, w.deps, true)).toBe('done');
  });
  it('и Turbo слов не нашла: честная карточка', async () => {
    const w = world(GIGAAM, { rerecognize: async () => ({ ok: false, error: 'No text recognized, old transcript kept' }) });
    expect(await afterMeeting('m1', '/f', null, w.env, w.deps, true)).toBe('nothing');
    expect(last(w.cards).kind).toBe('nothing');
  });
  it('Turbo не скачана: сначала вопрос, загрузка только по нажатию (и для «Услышан английский»)', async () => {
    for (const silent of [true, false]) {
      const w = world(GIGAAM, { ready: async () => false });
      expect(await afterMeeting('m1', '/f', HEARD, w.env, w.deps, silent)).toBe('asked');
      expect(w.calls).toEqual([]);
      const ask = last(w.cards);
      if (ask.kind !== 'ask') throw new Error('нет вопроса');
      expect(ask.mb).toBe(547);
      ask.accept();
      await tick();
      expect(w.calls[0]).toBe('obtain large-v3-turbo-q5_0');
      expect(last(w.cards).kind).toBe(silent ? 'recognized' : 'done');
    }
  });
  it('нет сети: «Повторить» идёт тем же путём', async () => {
    let online = false;
    const w = world(GIGAAM, { obtain: async () => online });
    expect(await afterMeeting('m1', '/f', null, w.env, w.deps, true)).toBe('offline');
    const card = last(w.cards);
    if (card.kind !== 'failed') throw new Error('нет ошибки');
    expect(card.silent).toBe(true);
    online = true;
    card.retry();
    await tick();
    expect(last(w.cards).kind).toBe('recognized');
  });
});

describe('русская встреча не уходит на перераспознавание (владелец 29.12.2026)', () => {
  it('56 минут русской речи, английского 3-19 %: ничего не происходит', async () => {
    for (const en of [83, 250, 520]) {
      const w = world();
      expect(await afterMeeting('m1', '/f', { ...HEARD, en_seconds: en, ru_seconds: 2700 - en }, w.env, w.deps)).toBe('skip');
      expect([...w.cards, ...w.calls]).toEqual([]);
    }
  });
  it('пятая часть и больше: распознаётся', () => {
    expect(shouldSwitch({ ...HEARD, en_seconds: 540, ru_seconds: 2160 }, 'ru')).toBe(true);
    expect(shouldSwitch({ ...HEARD, en_seconds: 0, ru_seconds: 0 }, 'ru')).toBe(false);
  });
  it('английский уже записан английскими словами (TinyASR): заново не распознаём', () => {
    const mixed = { ...HEARD, en_seconds: 540, ru_seconds: 2160 };
    expect(shouldSwitch({ ...mixed, written_seconds: 520 }, 'ru')).toBe(false);
    // TinyASR не скачана или не справилась: всё как раньше
    expect(shouldSwitch({ ...mixed, written_seconds: 0 }, 'ru')).toBe(true);
    // Записана лишь часть: без слов осталась пятая часть речи
    expect(shouldSwitch({ ...mixed, en_seconds: 1200, ru_seconds: 1500, written_seconds: 600 }, 'ru')).toBe(true);
    expect(missedShare({ ...mixed, written_seconds: 9999 })).toBe(0);
  });
});

describe('ход и остановка перераспознавания', () => {
  it('проценты на карточке, «Остановить» останавливает ядро, карточка хода не возвращается', async () => {
    let progress: (p: number) => void = () => undefined;
    let end: (r: { ok: false; error: string }) => void = () => undefined;
    const w = world(GIGAAM, {
      rerecognize: (_a, onProgress) => {
        progress = onProgress;
        return new Promise((r) => (end = r));
      },
    });
    const run = afterMeeting('m1', '/f', HEARD, w.env, w.deps);
    await tick();
    progress(42);
    const card = last(w.cards);
    if (card.kind !== 'working') throw new Error('нет хода');
    expect(card.percent).toBe(42);
    card.stop?.();
    const shown = w.cards.length;
    progress(43);
    expect(w.cards.length).toBe(shown);
    expect(w.calls).toContain('cancel');
    end({ ok: false, error: 'Retranscription cancelled' });
    expect(await run).toBe('stopped');
    expect(last(w.cards).kind).toBe('stopped');
    expect(w.replaced).toEqual([]);
  });
});
