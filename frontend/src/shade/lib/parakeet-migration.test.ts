import { describe, expect, it } from 'bun:test';
import {
  isFirstRunParakeet,
  migrateFromParakeet,
  migrationPlan,
  type MigrationCard,
  type MigrationDeps,
  type MigrationEnv,
  type MigrationMark,
} from './parakeet-migration';
import type { CurrentSpeech } from './speech-switch';
import type { SpeechTarget } from './speech-variant';

const PARAKEET: CurrentSpeech = { provider: 'parakeet', model: 'parakeet-tdt-0.6b-v3-int8', language: 'ru' };
const GIGAAM_T: SpeechTarget = { provider: 'gigaam', model: 'gigaam-v3-e2e-rnnt', language: 'ru' };

function world(uiLang = 'ru', over: Partial<MigrationDeps> = {}) {
  let current = { ...PARAKEET };
  const cards: MigrationCard[] = [];
  const marks: MigrationMark[] = [];
  const applied: SpeechTarget[] = [];
  let declined = 0;
  const env: MigrationEnv = {
    current: () => current,
    applyEngine: async (t) => {
      applied.push(t);
      current = { provider: t.provider, model: t.model, language: t.language };
    },
  };
  const deps: MigrationDeps = {
    uiLang: () => uiLang,
    obtain: async () => true,
    writeMark: (m) => marks.push(m),
    declineOffer: () => declined++,
    show: (c) => cards.push(c),
    log: () => undefined,
    ...over,
  };
  return {
    env,
    deps,
    cards,
    marks,
    applied,
    declined: () => declined,
    current: () => current,
    setCurrent: (c: CurrentSpeech) => (current = c),
  };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

describe('Перевод с Parakeet: кого переводить', () => {
  const base = { provider: 'parakeet', model: 'parakeet-tdt-0.6b-v3-int8', offerAnswer: null, pending: false, mark: null };
  it('Parakeet по умолчанию без признаков ручного выбора: переводить', () => {
    expect(isFirstRunParakeet(base)).toBe(true);
  });
  it('признаки ручного выбора или прошлого перевода: не трогать', () => {
    expect(isFirstRunParakeet({ ...base, model: 'parakeet-tdt-0.6b-v2-int8' })).toBe(false);
    expect(isFirstRunParakeet({ ...base, offerAnswer: 'declined' })).toBe(false);
    expect(isFirstRunParakeet({ ...base, offerAnswer: 'accepted' })).toBe(false);
    expect(isFirstRunParakeet({ ...base, offerAnswer: 'onboarding' })).toBe(false);
    expect(isFirstRunParakeet({ ...base, pending: true })).toBe(false);
    expect(isFirstRunParakeet({ ...base, mark: 'done' })).toBe(false);
    expect(isFirstRunParakeet({ ...base, mark: 'reverted' })).toBe(false);
    expect(isFirstRunParakeet({ ...base, mark: 'manual' })).toBe(false);
  });
  it('не Parakeet: не трогать', () => {
    expect(isFirstRunParakeet({ ...base, provider: 'localWhisper', model: 'large-v3-turbo' })).toBe(false);
    expect(isFirstRunParakeet({ ...base, provider: 'gigaam', model: 'gigaam-v3-e2e-rnnt' })).toBe(false);
    expect(isFirstRunParakeet({ ...base, provider: null, model: null })).toBe(false);
  });
  it('цель по языку интерфейса: русский → GigaAM, английский → Whisper Turbo с en', () => {
    expect(migrationPlan('ru', PARAKEET).target).toEqual(GIGAAM_T);
    expect(migrationPlan('en', PARAKEET).target).toEqual({ provider: 'localWhisper', model: 'large-v3-turbo-q5_0', language: 'en' });
    expect(migrationPlan('en', PARAKEET).spec.model).toBe('large-v3-turbo-q5_0');
  });
});

describe('Перевод с Parakeet: ход', () => {
  it('модель готова: движок записан, отметка done, одна карточка с «Вернуть»', async () => {
    const w = world();
    expect(await migrateFromParakeet(w.env, w.deps)).toBe('done');
    expect(w.applied).toEqual([GIGAAM_T]);
    expect(w.marks).toEqual(['done']);
    expect(w.cards.map((c) => c.kind)).toEqual(['done']);
  });

  it('до готовности распознаёт Parakeet: движок не трогаем, пока модель качается', async () => {
    let release: (v: boolean) => void = () => undefined;
    const w = world('ru', { obtain: () => new Promise<boolean>((r) => (release = r)) });
    const run = migrateFromParakeet(w.env, w.deps);
    await tick();
    expect(w.current()).toEqual(PARAKEET);
    release(true);
    expect(await run).toBe('done');
  });

  it('нет сети: тихо, без отметки и карточки, Parakeet работает, попытка при следующем запуске', async () => {
    const w = world('ru', { obtain: async () => false });
    expect(await migrateFromParakeet(w.env, w.deps)).toBe('offline');
    expect(w.applied).toEqual([]);
    expect(w.marks).toEqual([]);
    expect(w.cards).toEqual([]);
  });

  it('пока качалось, движок сменили руками: отметка manual, ничего не пишем', async () => {
    const w = world('ru', {
      obtain: async () => {
        w.setCurrent({ provider: 'localWhisper', model: 'small', language: 'ru' });
        return true;
      },
    });
    expect(await migrateFromParakeet(w.env, w.deps)).toBe('changed');
    expect(w.applied).toEqual([]);
    expect(w.marks).toEqual(['manual']);
    expect(w.cards).toEqual([]);
  });

  it('движок не записался: без отметки, попытка при следующем запуске', async () => {
    const w = world();
    w.env.applyEngine = async () => Promise.reject(new Error('db'));
    expect(await migrateFromParakeet(w.env, w.deps)).toBe('error');
    expect(w.marks).toEqual([]);
    expect(w.cards).toEqual([]);
  });
});

describe('Перевод с Parakeet: «Вернуть»', () => {
  it('снова Parakeet, отметка reverted, предложение GigaAM больше не показывается', async () => {
    const w = world();
    await migrateFromParakeet(w.env, w.deps);
    const done = w.cards[0];
    if (done.kind === 'done') done.revert();
    await tick();
    expect(w.current()).toEqual(PARAKEET);
    expect(w.marks).toEqual(['done', 'reverted']);
    expect(w.declined()).toBe(1);
    expect(w.cards.map((c) => c.kind)).toEqual(['done', 'reverted']);
  });

  it('Parakeet не записался: карточка ошибки, отметка остаётся done', async () => {
    const w = world();
    await migrateFromParakeet(w.env, w.deps);
    w.env.applyEngine = async () => Promise.reject(new Error('db'));
    const done = w.cards[0];
    if (done.kind === 'done') done.revert();
    await tick();
    expect(w.cards[1].kind).toBe('revert-failed');
    expect(w.marks).toEqual(['done']);
    expect(w.declined()).toBe(0);
  });
});
