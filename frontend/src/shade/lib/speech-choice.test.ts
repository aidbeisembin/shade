// Язык встреч и модель распознавания (решение владельца 04.12.2026): таблица случаев PR
// «язык × модель × скачана или нет × смена языка». bun test src/shade.
import { beforeEach, describe, expect, it, mock } from 'bun:test';

mock.module('@tauri-apps/api/event', () => ({ listen: async () => () => undefined }));

const store = new Map<string, string>();
const g = globalThis as unknown as Record<string, unknown>;
g.window = {
  setTimeout,
  clearTimeout,
  localStorage: {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  },
};

import type { ChoiceDeps, ConflictCard } from './speech-choice-app';

const choice = await import('./speech-choice');
const app = await import('./speech-choice-app');
const sw = await import('./speech-switch');
const { shouldSwitch } = await import('./english-heard');
const { variantOf } = await import('./speech-variant');

const { codeOfKind, langKind, modelChoiceOf, planLanguage, planModel, shownSpeech, specOf, unfitReason, autoModelId } = choice;

const GIGAAM = { provider: 'gigaam', model: 'gigaam-v3-e2e-rnnt' };
const TURBO = { provider: 'localWhisper', model: 'large-v3-turbo-q5_0' };
const TURBO_FULL = { provider: 'localWhisper', model: 'large-v3-turbo' };
const PARAKEET = { provider: 'parakeet', model: 'parakeet-tdt-0.6b-v3-int8' };
const SMALL = { provider: 'localWhisper', model: 'small' };

type Speech = { provider: string | null; model: string | null; language: string | null };

/** Ядро и экран для теста: что записано, что качается, какие карточки показаны. */
function world(start: Speech, downloaded: string[] = []) {
  const state = { current: { ...start } as Speech, pending: null as ReturnType<typeof sw.readPending>, cards: [] as ConflictCard[], cancelled: [] as string[], ensured: [] as string[], applyFails: false };
  const deps: ChoiceDeps = {
    readPending: () => state.pending,
    chooseVariant: (variant, current, language) => {
      const plan = sw.planChoice(variant, current, language);
      state.pending = plan.kind === 'wait' ? plan.pending : null;
      return plan;
    },
    clearPending: () => void (state.pending = null),
    pendingModel: (p) => sw.pendingModel(p),
    setLanguage: (code) => void (state.current.language = code),
    applyEngine: async (target) => {
      if (state.applyFails) throw new Error('database is locked');
      state.current = { provider: target.provider, model: target.model, language: target.language };
      state.pending = null;
    },
    check: async (spec) => downloaded.includes(spec.model),
    ensure: (spec) => void state.ensured.push(spec.model),
    cancel: (spec) => void state.cancelled.push(spec.model),
    showConflict: (card) => void state.cards.push(card),
    log: () => undefined,
  };
  /** Что видит человек: язык и выбор модели. */
  const view = () => {
    const shown = shownSpeech(state.current, app.pendingView(state.pending));
    return { lang: langKind(shown.language), code: shown.language, model: modelChoiceOf(shown.provider, shown.model, shown.language) };
  };
  return { state, deps, view };
}

beforeEach(() => {
  store.clear();
  sw.resetPendingForTest();
  app.resetManualForTest();
});

describe('сохранённые значения → новый экран (без нового ключа)', () => {
  it('одна отметка → её язык, модель по правилу → «Авто»', () => {
    expect(world({ ...GIGAAM, language: 'ru' }).view()).toEqual({ lang: 'ru', code: 'ru', model: 'auto' });
    expect(world({ ...TURBO, language: 'en' }).view()).toEqual({ lang: 'en', code: 'en', model: 'auto' });
  });
  it('обе отметки → «Русский и английский», «Авто»', () => {
    expect(world({ ...TURBO, language: 'ru-en' }).view()).toEqual({ lang: 'ru-en', code: 'ru-en', model: 'auto' });
  });
  it('другой язык речи → «Другой…» с тем же кодом, «Авто»', () => {
    expect(world({ ...TURBO, language: 'de' }).view()).toEqual({ lang: 'other', code: 'de', model: 'auto' });
    expect(world({ ...TURBO, language: 'auto' }).view().lang).toBe('other');
  });
  it('полная Turbo считается Whisper Turbo: «Авто» без загрузки q5_0', () => {
    expect(world({ ...TURBO_FULL, language: 'en' }).view().model).toBe('auto');
    expect(specOf('whisper-turbo', TURBO_FULL.provider, TURBO_FULL.model).model).toBe('large-v3-turbo');
  });
  it('прежний «Русский с английскими терминами» → ручной выбор Whisper Turbo', () => {
    expect(world({ ...TURBO, language: 'ru' }).view()).toEqual({ lang: 'ru', code: 'ru', model: 'whisper-turbo' });
  });
  it('Parakeet и Whisper других размеров → ручной выбор той же модели, сжатые узнаются', () => {
    expect(world({ ...PARAKEET, language: 'ru' }).view().model).toBe('parakeet');
    expect(modelChoiceOf('parakeet', 'parakeet-tdt-0.6b-v2-int8', 'ru')).toBe('parakeet');
    expect(specOf('parakeet', 'parakeet', 'parakeet-tdt-0.6b-v2-int8').model).toBe('parakeet-tdt-0.6b-v2-int8');
    expect(modelChoiceOf('localWhisper', 'small-q5_1', 'ru')).toBe('whisper-small');
    expect(modelChoiceOf('localWhisper', 'large-v3-q5_0', 'en')).toBe('whisper-large');
    expect(modelChoiceOf('localWhisper', 'tiny', 'en')).toBe('whisper-tiny');
  });
  it('провайдер не из списка (облако оригинала) → «unknown», не теряется', () => {
    expect(modelChoiceOf('deepgram', 'nova-2-phonecall', 'en')).toBe('unknown');
  });
  it('ожидающий вариант показывается выбранным, пока качается модель', () => {
    const w = world({ ...TURBO, language: 'en' });
    app.chooseLanguage('ru', w.state.current, w.deps);
    expect(w.state.current).toEqual({ ...TURBO, language: 'en' }); // распознаёт прежняя
    expect(w.view()).toEqual({ lang: 'ru', code: 'ru', model: 'auto' });
  });
});

describe('«Авто» по языку', () => {
  it('Русский → GigaAM; English → Turbo; Русский и английский → Turbo ru-en; Другой → Turbo на нём', () => {
    expect(autoModelId('ru')).toBe('gigaam');
    expect(autoModelId('en')).toBe('whisper-turbo');
    expect(autoModelId('ru-en')).toBe('whisper-turbo');
    expect(autoModelId('de')).toBe('whisper-turbo');
    expect(planModel('auto', { ...PARAKEET, language: 'ru-en' })).toEqual({ kind: 'variant', variant: 'ru-en' });
    expect(planModel('auto', { ...PARAKEET, language: 'de' })).toEqual({ kind: 'variant', variant: 'other', language: 'de' });
  });
  it('«Другой…» без заданного языка: «Определять сам»; заданный сохраняется', () => {
    expect(codeOfKind('other', 'ru')).toBe('auto');
    expect(codeOfKind('other', 'de')).toBe('de');
    expect(codeOfKind('ru-en', 'de')).toBe('ru-en');
  });
});

describe('модель не подходит языку: карточка выключена с причиной', () => {
  it('GigaAM: только русский', () => {
    expect(unfitReason('gigaam', 'ru')).toBeNull();
    expect(unfitReason('gigaam', 'en')).toBe('noEnglish');
    expect(unfitReason('gigaam', 'ru-en')).toBe('noEnglish');
    expect(unfitReason('gigaam', 'de')).toBe('onlyRussian');
  });
  it('Parakeet: русский, английский, оба и «Определять сам»; заданный другой язык нет', () => {
    for (const code of ['ru', 'en', 'ru-en', 'auto']) expect(unfitReason('parakeet', code)).toBeNull();
    expect(unfitReason('parakeet', 'de')).toBe('noLanguage');
  });
  it('Whisper любого размера подходит любому языку', () => {
    for (const code of ['ru', 'en', 'ru-en', 'de']) expect(unfitReason('whisper-small', code)).toBeNull();
  });
  it('выключенную не выбрать: ничего не меняется', async () => {
    const w = world({ ...TURBO, language: 'en' }, ['gigaam-v3-e2e-rnnt']);
    await app.chooseModel('gigaam', w.state.current, w.deps);
    expect(w.state.current).toEqual({ ...TURBO, language: 'en' });
    expect(w.state.pending).toBeNull();
  });
});

describe('смена языка', () => {
  it('«Авто», та же модель (English → Русский и английский): только язык, сразу', () => {
    const w = world({ ...TURBO, language: 'en' });
    app.chooseLanguage('ru-en', w.state.current, w.deps);
    expect(w.state.current).toEqual({ ...TURBO, language: 'ru-en' });
    expect(w.state.pending).toBeNull();
    expect(w.state.cards).toEqual([]);
  });
  it('«Авто», другая модель не скачана (English → Русский): до конца загрузки распознаёт прежняя', () => {
    const w = world({ ...TURBO, language: 'en' });
    app.chooseLanguage('ru', w.state.current, w.deps);
    expect(w.state.pending?.variant).toBe('ru');
    expect(w.state.current).toEqual({ ...TURBO, language: 'en' });
    // Загрузка кончилась: SpeechKeeper пишет цель ожидания
    expect(sw.targetForPending(w.state.pending!, w.state.current)).toEqual({ ...GIGAAM, language: 'ru' });
  });
  it('«Авто», Русский → English: Whisper Turbo, GigaAM не мешает', () => {
    const w = world({ ...GIGAAM, language: 'ru' });
    app.chooseLanguage('en', w.state.current, w.deps);
    expect(w.state.pending?.variant).toBe('en');
    expect(w.view()).toEqual({ lang: 'en', code: 'en', model: 'auto' });
    expect(w.state.cards).toEqual([]);
  });
  it('ручная модель подходит (Parakeet, Русский → English): остаётся, меняется язык', () => {
    const w = world({ ...PARAKEET, language: 'ru' });
    app.chooseLanguage('en', w.state.current, w.deps);
    expect(w.state.current).toEqual({ ...PARAKEET, language: 'en' });
    expect(w.state.cards).toEqual([]);
  });
  it('ручная Whisper small подходит любому языку: остаётся', () => {
    const w = world({ ...SMALL, language: 'ru' });
    app.chooseLanguage('de', w.state.current, w.deps);
    expect(w.state.current).toEqual({ ...SMALL, language: 'de' });
  });
  it('ручная Whisper Turbo (Русский → Русский и английский): остаётся, язык сразу', () => {
    const w = world({ ...TURBO, language: 'ru' });
    app.chooseLanguage('ru-en', w.state.current, w.deps);
    expect(w.state.current).toEqual({ ...TURBO, language: 'ru-en' });
    expect(w.view().model).toBe('auto'); // совпала с «Авто»: дальше ведёт себя как «Авто» (цена без ключа)
  });
  it('ручная модель не подходит (Parakeet, Русский → немецкий): «Авто» и одна карточка с причиной', () => {
    const w = world({ ...PARAKEET, language: 'ru' });
    app.chooseLanguage('de', w.state.current, w.deps);
    expect(w.state.pending?.variant).toBe('other');
    expect(w.view()).toEqual({ lang: 'other', code: 'de', model: 'auto' });
    expect(w.state.cards).toHaveLength(1);
    expect(w.state.cards[0]).toMatchObject({ kind: 'reset', from: 'parakeet', to: 'whisper-turbo', reason: 'noLanguage' });
  });
  it('«Вернуть» ставит прежние язык и модель, загрузка «Авто» отменяется', async () => {
    const w = world({ ...PARAKEET, language: 'ru' });
    app.chooseLanguage('de', w.state.current, w.deps);
    (w.state.cards[0] as { revert: () => void }).revert();
    await new Promise((r) => setTimeout(r, 0));
    expect(w.state.current).toEqual({ ...PARAKEET, language: 'ru' });
    expect(w.state.pending).toBeNull();
    expect(w.state.cancelled).toContain('large-v3-turbo-q5_0');
    expect(w.state.cards.at(-1)).toEqual({ kind: 'reverted' });
  });
  it('«Вернуть» не записалось (ядро отказало): карточка ошибки, «Авто» остаётся', async () => {
    const w = world({ ...PARAKEET, language: 'ru' });
    app.chooseLanguage('de', w.state.current, w.deps);
    w.state.applyFails = true;
    (w.state.cards[0] as { revert: () => void }).revert();
    await new Promise((r) => setTimeout(r, 0));
    expect(w.state.cards.at(-1)).toEqual({ kind: 'revert-failed', error: 'Error: database is locked' });
  });
  it('облачный провайдер оригинала: только язык, модель не трогаем', () => {
    const w = world({ provider: 'deepgram', model: 'nova-2-phonecall', language: 'en' });
    app.chooseLanguage('ru', w.state.current, w.deps);
    expect(w.state.current).toEqual({ provider: 'deepgram', model: 'nova-2-phonecall', language: 'ru' });
  });
  it('тот же язык: ничего', () => {
    expect(planLanguage({ ...GIGAAM, language: 'ru' }, 'ru')).toEqual({ kind: 'nothing' });
  });
});

describe('выбор модели', () => {
  it('Whisper Turbo при языке «Русский»: ручной выбор, ждёт загрузку, если её нет', async () => {
    const w = world({ ...GIGAAM, language: 'ru' });
    await app.chooseModel('whisper-turbo', w.state.current, w.deps);
    expect(w.state.pending?.variant).toBe('ru-terms');
    expect(w.state.current).toEqual({ ...GIGAAM, language: 'ru' });
    expect(w.view().model).toBe('whisper-turbo');
  });
  it('«Авто» с ручной модели: вариант по языку', async () => {
    const w = world({ ...TURBO, language: 'ru' });
    await app.chooseModel('auto', w.state.current, w.deps);
    expect(w.state.pending?.variant).toBe('ru');
    expect(w.view().model).toBe('auto');
  });
  it('Parakeet скачана: записывается сразу', async () => {
    const w = world({ ...GIGAAM, language: 'ru' }, [PARAKEET.model]);
    await app.chooseModel('parakeet', w.state.current, w.deps);
    expect(w.state.current).toEqual({ ...PARAKEET, language: 'ru' });
    expect(app.readManual()).toBeNull();
  });
  it('Parakeet не скачана: качается, распознаёт прежняя; скачалась - записывается', async () => {
    const w = world({ ...GIGAAM, language: 'ru' });
    await app.chooseModel('parakeet', w.state.current, w.deps);
    expect(w.state.ensured).toEqual([PARAKEET.model]);
    expect(w.state.current).toEqual({ ...GIGAAM, language: 'ru' });
    expect(w.view().model).toBe('parakeet');
    expect(await app.settleManual(w.state.current, false, w.deps)).toBe('wait');
    expect(await app.settleManual(w.state.current, true, w.deps)).toBe('applied');
    expect(w.state.current).toEqual({ ...PARAKEET, language: 'ru' });
  });
  it('ручная модель качалась, а движок сменили иначе: выбор снимается', async () => {
    const w = world({ ...GIGAAM, language: 'ru' });
    await app.chooseModel('whisper-small', w.state.current, w.deps);
    w.state.current = { ...TURBO, language: 'ru' };
    expect(await app.settleManual(w.state.current, true, w.deps)).toBe('stale');
    expect(w.state.current).toEqual({ ...TURBO, language: 'ru' });
  });
  it('передумали, пока качалась ручная: загрузка отменяется', async () => {
    const w = world({ ...GIGAAM, language: 'ru' });
    await app.chooseModel('whisper-small', w.state.current, w.deps);
    await app.chooseModel('auto', w.state.current, w.deps);
    expect(w.state.cancelled).toEqual(['small']);
    expect(app.readManual()).toBeNull();
    expect(w.view().model).toBe('auto');
  });
  it('ручная поверх ожидающего варианта: ожидание и его загрузка снимаются', async () => {
    const w = world({ ...TURBO, language: 'en' });
    app.chooseLanguage('ru', w.state.current, w.deps); // ждёт GigaAM
    await app.chooseModel('parakeet', w.state.current, w.deps);
    expect(w.state.pending).toBeNull();
    expect(w.state.cancelled).toContain('gigaam-v3-e2e-rnnt');
    expect(w.view()).toEqual({ lang: 'en', code: 'en', model: 'parakeet' });
  });
  it('выбрали ту же модель, что стоит: ничего', () => {
    expect(planModel('parakeet', { ...PARAKEET, language: 'ru' })).toEqual({ kind: 'nothing' });
  });
});

describe('«Услышан английский» как раньше: только Русский на GigaAM', () => {
  const tally = { en_seconds: 120, ru_seconds: 600, unsure_seconds: 0, en_chunks: 20, judged_chunks: 60, guard_ready: true, heard: true };
  it('Русский + «Авто» (GigaAM): переход', () => {
    expect(shouldSwitch(tally, variantOf(GIGAAM.provider, GIGAAM.model, 'ru'))).toBe(true);
  });
  it('Русский + ручная Turbo, English, Русский и английский: нет', () => {
    expect(shouldSwitch(tally, variantOf(TURBO.provider, TURBO.model, 'ru'))).toBe(false);
    expect(shouldSwitch(tally, variantOf(TURBO.provider, TURBO.model, 'en'))).toBe(false);
    expect(shouldSwitch(tally, variantOf(TURBO.provider, TURBO.model, 'ru-en'))).toBe(false);
    expect(shouldSwitch(tally, variantOf(PARAKEET.provider, PARAKEET.model, 'ru'))).toBe(false);
  });
});
