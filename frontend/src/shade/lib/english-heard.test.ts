import { beforeEach, describe, expect, it } from 'bun:test';
import {
  afterMeeting,
  isAutoRerecognizing,
  resetEnglishForTest,
  runAfterMeeting,
  setEnglishEnv,
  shouldSwitch,
  type EnglishCard,
  type EnglishDeps,
  type EnglishEnv,
  type EnglishTally,
} from './english-heard';
import type { CurrentSpeech } from './speech-switch';
import type { SpeechTarget } from './speech-variant';

const GIGAAM: CurrentSpeech = { provider: 'gigaam', model: 'gigaam-v3-e2e-rnnt', language: 'ru' };
const RU_EN: CurrentSpeech = { provider: 'localWhisper', model: 'large-v3-turbo-q5_0', language: 'ru-en' };

const HEARD: EnglishTally = { en_seconds: 120, ru_seconds: 600, unsure_seconds: 10, en_chunks: 20, judged_chunks: 140, guard_ready: true, heard: true };

function world(start: CurrentSpeech = GIGAAM, over: Partial<EnglishDeps> = {}) {
  let current = { ...start };
  const cards: EnglishCard[] = [];
  const applied: SpeechTarget[] = [];
  const calls: string[] = [];
  const replaced: string[] = [];
  const env: EnglishEnv = {
    current: () => current,
    applyEngine: async (t) => {
      applied.push(t);
      current = { provider: t.provider, model: t.model, language: t.language };
    },
  };
  const deps: EnglishDeps = {
    obtain: async (spec) => {
      calls.push(`obtain ${spec.model}`);
      return true;
    },
    rerecognize: async (a) => {
      calls.push(`rerec ${a.meetingId} ${a.provider}/${a.model} ${a.language}`);
      expect(isAutoRerecognizing(a.meetingId)).toBe(true);
      return { ok: true };
    },
    restore: async (id) => {
      calls.push(`restore ${id}`);
    },
    show: (c) => cards.push(c),
    replaced: (id) => replaced.push(id),
    log: () => undefined,
    ...over,
  };
  return { env, deps, cards, applied, calls, replaced, current: () => current };
}

const last = (cards: EnglishCard[]) => cards[cards.length - 1];

beforeEach(() => resetEnglishForTest());

describe('«Услышан английский»: когда переходить', () => {
  it('нужны работавший определитель, порог ядра и выбор «Русский» или уже «Русский и английский»', () => {
    expect(shouldSwitch(HEARD, 'ru')).toBe(true);
    expect(shouldSwitch(HEARD, 'ru-en')).toBe(true);
    expect(shouldSwitch({ ...HEARD, heard: false }, 'ru')).toBe(false);
    expect(shouldSwitch({ ...HEARD, guard_ready: false }, 'ru')).toBe(false);
    expect(shouldSwitch(null, 'ru')).toBe(false);
    // Выбор человека не трогаем: English, «Русский с терминами», другой язык, ручной движок
    expect(shouldSwitch(HEARD, 'en')).toBe(false);
    expect(shouldSwitch(HEARD, 'ru-terms')).toBe(false);
    expect(shouldSwitch(HEARD, 'other')).toBe(false);
    expect(shouldSwitch(HEARD, null)).toBe(false);
  });

  it('английский не услышан: ничего не происходит, карточки нет', async () => {
    const w = world();
    expect(await afterMeeting('m1', '/f', { ...HEARD, heard: false }, w.env, w.deps)).toBe('skip');
    expect(w.cards).toEqual([]);
    expect(w.calls).toEqual([]);
  });
});

describe('«Услышан английский»: переход', () => {
  it('докачать Turbo, распознать встречу в ru-en, отметить English, одна карточка с «Вернуть»', async () => {
    const w = world();
    expect(await afterMeeting('m1', '/f', HEARD, w.env, w.deps)).toBe('done');
    expect(w.calls).toEqual(['obtain large-v3-turbo-q5_0', 'rerec m1 localWhisper/large-v3-turbo-q5_0 ru-en']);
    expect(w.applied).toEqual([{ provider: 'localWhisper', model: 'large-v3-turbo-q5_0', language: 'ru-en' }]);
    expect(w.cards.map((c) => c.kind + ('step' in c ? `:${c.step}` : ''))).toEqual(['working:download', 'working:rerec', 'done']);
    expect(isAutoRerecognizing('m1')).toBe(false);
  });

  it('уже «Русский и английский» (прошлая встреча перешла): движок не пишется заново', async () => {
    const w = world(RU_EN);
    expect(await afterMeeting('m2', '/f', HEARD, w.env, w.deps)).toBe('done');
    expect(w.applied).toEqual([]);
    expect(w.calls[1]).toBe('rerec m2 localWhisper/large-v3-turbo-q5_0 ru-en');
  });

  it('нет сети: карточка с «Повторить», текст GigaAM и движок не тронуты; повтор доводит до конца', async () => {
    let online = false;
    const w = world(GIGAAM, { obtain: async () => online });
    expect(await afterMeeting('m1', '/f', HEARD, w.env, w.deps)).toBe('offline');
    const card = last(w.cards);
    expect(card.kind).toBe('failed');
    expect(card.kind === 'failed' && card.reason).toBe('offline');
    expect(w.calls).toEqual([]);
    expect(w.applied).toEqual([]);
    online = true;
    if (card.kind === 'failed') card.retry();
    await new Promise((r) => setTimeout(r, 0));
    expect(last(w.cards).kind).toBe('done');
    expect(w.applied.length).toBe(1);
  });

  it('ядро не распознало (ошибка события или отказ команды): «Повторить», движок не меняется', async () => {
    const w = world(GIGAAM, { rerecognize: async () => ({ ok: false, error: 'boom' }) });
    expect(await afterMeeting('m1', '/f', HEARD, w.env, w.deps)).toBe('error');
    const card = last(w.cards);
    expect(card.kind === 'failed' && card.reason).toBe('error');
    expect(w.applied).toEqual([]);
    expect(isAutoRerecognizing('m1')).toBe(false);

    const thrown = world(GIGAAM, { rerecognize: async () => Promise.reject(new Error('busy')) });
    expect(await afterMeeting('m1', '/f', HEARD, thrown.env, thrown.deps)).toBe('error');
  });

  it('отметка не записалась: текст уже новый, карточка «Услышан английский» всё равно', async () => {
    const w = world();
    w.env.applyEngine = async () => Promise.reject(new Error('db'));
    expect(await afterMeeting('m1', '/f', HEARD, w.env, w.deps)).toBe('done');
    expect(last(w.cards).kind).toBe('done');
  });
});

describe('«Услышан английский»: «Вернуть»', () => {
  it('прежний текст из файла, прежний движок GigaAM, страница встречи перечитывает', async () => {
    const w = world();
    await afterMeeting('m1', '/f', HEARD, w.env, w.deps);
    const done = last(w.cards);
    if (done.kind === 'done') done.revert();
    await new Promise((r) => setTimeout(r, 0));
    expect(w.calls).toContain('restore m1');
    expect(w.replaced).toEqual(['m1']);
    expect(w.current()).toEqual(GIGAAM);
    expect(last(w.cards).kind).toBe('reverted');
  });

  it('до перехода уже был ru-en: текст возвращается, движок остаётся', async () => {
    const w = world(RU_EN);
    await afterMeeting('m2', '/f', HEARD, w.env, w.deps);
    const done = last(w.cards);
    if (done.kind === 'done') done.revert();
    await new Promise((r) => setTimeout(r, 0));
    expect(w.applied).toEqual([]);
    expect(w.current()).toEqual(RU_EN);
  });

  it('файла прежнего текста нет: карточка ошибки, движок не меняется', async () => {
    const w = world(GIGAAM, { restore: async () => Promise.reject(new Error('no previous transcript')) });
    await afterMeeting('m1', '/f', HEARD, w.env, w.deps);
    const done = last(w.cards);
    if (done.kind === 'done') done.revert();
    await new Promise((r) => setTimeout(r, 0));
    expect(last(w.cards).kind).toBe('revert-failed');
    expect(w.replaced).toEqual([]);
    expect(w.current()).toEqual(RU_EN);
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
    await new Promise((r) => setTimeout(r, 0));
    expect(order).toEqual(['start m1']);
    release();
    await first;
    await second;
    expect(order).toEqual(['start m1', 'end m1', 'start m2', 'end m2']);
  });
});
