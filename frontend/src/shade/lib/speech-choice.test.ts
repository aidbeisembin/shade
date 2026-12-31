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
const { variantOf, wantsGuard } = await import('./speech-variant');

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
  it('карточка модели - один и тот же объект при каждом вызове (экран держит его в зависимостях эффектов)', () => {
    expect(specOf('parakeet', 'parakeet', 'parakeet-tdt-0.6b-v2-int8')).toBe(specOf('parakeet', 'parakeet', 'parakeet-tdt-0.6b-v2-int8'));
    expect(specOf('parakeet', PARAKEET.provider, PARAKEET.model)).toBe(specOf('parakeet'));
    expect(specOf('whisper-small', 'localWhisper', 'small-q5_1')).toBe(specOf('whisper-small', 'localWhisper', 'small-q5_1'));
    expect(specOf('whisper-turbo', TURBO_FULL.provider, TURBO_FULL.model)).toBe(specOf('whisper-turbo', TURBO_FULL.provider, TURBO_FULL.model));
  });
  it('провайдер не из списка (облако оригинала) → «unknown», не теряется', () => {
    expect(modelChoiceOf('deepgram', 'nova-2-phonecall', 'en')).toBe('unknown');
  });
  it('ожидающий вариант показывается выбранным, пока качается модель', () => {
    const w = world({ ...TURBO, language: 'en' });
    app.chooseLanguage('ru', w.state.current, w.deps);
    expect(w.state.current).toEqual({ ...TURBO, language: 'ru' }); // распознаёт прежняя, уже по-русски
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

describe('чего модель не умеет для языка: причина в описании, выбор открыт', () => {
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
});

describe('смена языка', () => {
  it('«Авто», та же модель (English → Русский и английский): только язык, сразу', () => {
    const w = world({ ...TURBO, language: 'en' });
    app.chooseLanguage('ru-en', w.state.current, w.deps);
    expect(w.state.current).toEqual({ ...TURBO, language: 'ru-en' });
    expect(w.state.pending).toBeNull();
    expect(w.state.cards).toEqual([]);
  });
  it('«Авто», GigaAM не скачана (English + Turbo → Русский): Turbo сразу по-русски, GigaAM после загрузки', () => {
    const w = world({ ...TURBO, language: 'en' });
    app.chooseLanguage('ru', w.state.current, w.deps);
    expect(w.state.pending?.variant).toBe('ru');
    expect(w.state.current).toEqual({ ...TURBO, language: 'ru' }); // язык сразу, модель прежняя
    expect(sw.isStale(w.state.pending!, w.state.current)).toBe(false); // смена языка ожидание не снимает
    expect(w.state.cards).toEqual([]);
    // Загрузка кончилась: SpeechKeeper пишет цель ожидания
    expect(sw.targetForPending(w.state.pending!, w.state.current)).toEqual({ ...GIGAAM, language: 'ru' });
  });
  it('«Авто», Русский и английский или немецкий на Turbo → Русский: язык тоже сразу', () => {
    for (const from of ['ru-en', 'de', 'auto']) {
      sw.resetPendingForTest();
      const w = world({ ...TURBO, language: from });
      app.chooseLanguage('ru', w.state.current, w.deps);
      expect(w.state.current).toEqual({ ...TURBO, language: 'ru' });
      expect(w.state.pending?.variant).toBe('ru');
    }
  });
  it('ожидание GigaAM пропало (не записалось после загрузки): остаётся Turbo на русском, ручной выбор', () => {
    const w = world({ ...TURBO, language: 'en' });
    app.chooseLanguage('ru', w.state.current, w.deps);
    w.state.pending = null; // SpeechKeeper снимает ожидание при отказе записи, тост «не переключилось»
    expect(w.view()).toEqual({ lang: 'ru', code: 'ru', model: 'whisper-turbo' });
  });
  it('передумали, пока качается GigaAM (→ Русский → English): язык сразу назад, ожидание снято', () => {
    const w = world({ ...TURBO, language: 'en' });
    app.chooseLanguage('ru', w.state.current, w.deps);
    app.chooseLanguage('en', { ...w.state.current }, w.deps);
    expect(w.state.current).toEqual({ ...TURBO, language: 'en' });
    expect(w.state.pending).toBeNull();
    expect(w.view()).toEqual({ lang: 'en', code: 'en', model: 'auto' });
  });
  it('«Авто», Русский → English: GigaAM английский не понимает, язык ждёт вместе с Turbo', () => {
    const w = world({ ...GIGAAM, language: 'ru' });
    app.chooseLanguage('en', w.state.current, w.deps);
    expect(w.state.pending?.variant).toBe('en');
    expect(w.state.current).toEqual({ ...GIGAAM, language: 'ru' }); // GigaAM распознаёт по-русски до загрузки
    expect(w.view()).toEqual({ lang: 'en', code: 'en', model: 'auto' });
    expect(w.state.cards).toEqual([]);
  });
  it('«Авто», Русский → немецкий: GigaAM не понимает, язык ждёт вместе с Turbo', () => {
    const w = world({ ...GIGAAM, language: 'ru' });
    app.chooseLanguage('de', w.state.current, w.deps);
    expect(w.state.current).toEqual({ ...GIGAAM, language: 'ru' });
    expect(w.view()).toEqual({ lang: 'other', code: 'de', model: 'auto' });
  });
  it('languageNow: только когда текущая модель понимает новый язык', () => {
    const { languageNow } = choice;
    expect(languageNow({ ...TURBO, language: 'en' }, 'ru')).toBe(true);
    expect(languageNow({ ...GIGAAM, language: 'ru' }, 'en')).toBe(false);
    expect(languageNow({ ...PARAKEET, language: 'ru' }, 'de')).toBe(false);
    expect(languageNow({ ...PARAKEET, language: 'ru' }, 'en')).toBe(true);
    expect(languageNow({ provider: 'deepgram', model: 'nova-2', language: 'en' }, 'ru')).toBe(false);
    expect(languageNow({ ...TURBO, language: 'ru' }, 'ru')).toBe(false);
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
    expect(w.view()).toEqual({ lang: 'ru', code: 'ru', model: 'parakeet' }); // язык записан сразу
  });
  it('выбрали ту же модель, что стоит: ничего', () => {
    expect(planModel('parakeet', { ...PARAKEET, language: 'ru' })).toEqual({ kind: 'nothing' });
  });
});

describe('«Удалить» у скачанной модели: не распознаёт, не ждёт загрузки, не рекомендована', () => {
  const ctx = (current: Speech, shown: Speech = current, recording = false) => ({ current, shown, recording, recommended: choice.recommendedModelId(shown.language, false) });
  const can = (id: Parameters<typeof choice.deletable>[0], c: ReturnType<typeof ctx>) => choice.deletable(id, specOf(id, c.shown.provider, c.shown.model), c);
  it('English + Turbo: GigaAM, Parakeet, Small удаляются; Turbo нет (распознаёт)', () => {
    const c = ctx({ ...TURBO, language: 'en' });
    expect(can('gigaam', c)).toBe(true); // английский не понимает, не нужна
    expect(can('parakeet', c)).toBe(true);
    expect(can('whisper-small', c)).toBe(true);
    expect(can('whisper-turbo', c)).toBe(false);
  });
  it('Русский + ручная Parakeet: Parakeet распознаёт, GigaAM рекомендована - обе нет; Turbo да', () => {
    const c = ctx({ ...PARAKEET, language: 'ru' });
    expect(can('parakeet', c)).toBe(false);
    expect(can('gigaam', c)).toBe(false);
    expect(can('whisper-turbo', c)).toBe(true);
  });
  it('модель ждёт загрузки (показана выбранной): не удаляется, прежняя тоже (распознаёт)', () => {
    const current = { ...TURBO, language: 'ru' };
    const shown = { ...GIGAAM, language: 'ru' };
    expect(can('gigaam', ctx(current, shown))).toBe(false);
    expect(can('whisper-turbo', ctx(current, shown))).toBe(false);
  });
  it('Whisper tiny при GigaAM: нет (определитель «Услышан английский»); при Turbo English: да', () => {
    expect(can('whisper-tiny', ctx({ ...GIGAAM, language: 'ru' }))).toBe(false);
    expect(can('whisper-tiny', ctx({ ...TURBO, language: 'en' }, { ...GIGAAM, language: 'ru' }))).toBe(false);
    expect(can('whisper-tiny', ctx({ ...TURBO, language: 'en' }))).toBe(true);
  });
  it('«Оба» на русском Mac, распознаёт Turbo: рекомендованная GigaAM не удаляется', () => {
    const c = { ...ctx({ ...TURBO, language: 'ru-en' }), recommended: 'gigaam' as const };
    expect(can('gigaam', c)).toBe(false);
  });
  it('во время записи не удаляется ничего', () => {
    expect(can('parakeet', ctx({ ...TURBO, language: 'en' }, { ...TURBO, language: 'en' }, true))).toBe(false);
  });
  it('облачный провайдер оригинала: удаляются все, кроме рекомендованной', () => {
    const c = ctx({ provider: 'deepgram', model: 'nova-2', language: 'ru' });
    expect(can('gigaam', c)).toBe(false);
    expect(can('whisper-turbo', c)).toBe(true);
  });
});

describe('«Услышан английский» как раньше: только Русский на GigaAM', () => {
  const tally = { en_seconds: 240, ru_seconds: 600, unsure_seconds: 0, en_chunks: 20, judged_chunks: 60, guard_ready: true, heard: true };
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

// ─── Чистка настроек 04.12.2026: таблица случаев PR #79, «Язык встреч» и «Модель» ───

describe('язык встреч: таблетки и одна подпись, меняется с выбором', () => {
  const { LANG_CAPTION, LANG_SEGMENT, LANG_KINDS } = choice;
  it('четыре таблетки по порядку: Русский, English, Оба, Другой…', () => {
    expect(LANG_KINDS.map((k) => LANG_SEGMENT[k])).toEqual(['langOptRu', 'langOptEn', 'langOptBoth', 'langOptOther']);
  });
  it('у каждого пункта своя подпись', () => {
    expect(LANG_KINDS.map((k) => LANG_CAPTION[k])).toEqual(['langOptRuHint', 'langCapEn', 'langOptRuEnHint', 'langCapOther']);
    expect(new Set(LANG_KINDS.map((k) => LANG_CAPTION[k])).size).toBe(4);
  });
  it('заданный раньше немецкий: таблетка «Другой…», «Другой…» сохраняет язык', () => {
    expect(langKind('de')).toBe('other');
    expect(codeOfKind('other', 'de')).toBe('de');
    expect(codeOfKind('other', 'ru')).toBe('auto');
  });
});

describe('«Рекомендуем»: русский Mac или интерфейс → GigaAM (владелец 28.12.2026)', () => {
  const { recommendedModelId, prefersRussian } = choice;
  it('русский у человека: язык интерфейса или язык системы', () => {
    expect(prefersRussian('ru', 'en')).toBe(true);
    expect(prefersRussian('en', 'ru')).toBe(true);
    expect(prefersRussian('en', 'de')).toBe(false);
    expect(prefersRussian('en', null)).toBe(false);
  });
  it('Русский, «Оба» и «Определять сам» у русского человека → GigaAM', () => {
    for (const code of ['ru', 'ru-en', 'auto', null]) expect(recommendedModelId(code, true)).toBe('gigaam');
  });
  it('язык встреч задан другим (English, немецкий) → Turbo и на русском Mac: GigaAM их не понимает', () => {
    expect(recommendedModelId('en', true)).toBe('whisper-turbo');
    expect(recommendedModelId('de', true)).toBe('whisper-turbo');
  });
  it('не русский человек: GigaAM только для встреч на русском', () => {
    expect(recommendedModelId('ru', false)).toBe('gigaam');
    for (const code of ['ru-en', 'en', 'auto', null]) expect(recommendedModelId(code, false)).toBe('whisper-turbo');
  });
});

describe('выбор модели ничем не закрыт (владелец 28.12.2026)', () => {
  it('«Оба» → GigaAM скачана или нет: ждёт GigaAM, язык встреч станет русским', async () => {
    const w = world({ ...TURBO, language: 'ru-en' });
    await app.chooseModel('gigaam', w.state.current, w.deps);
    expect(w.state.pending?.variant).toBe('ru');
    expect(w.state.current).toEqual({ ...TURBO, language: 'ru-en' }); // до загрузки распознаёт прежняя
    expect(sw.targetForPending(w.state.pending!, w.state.current)).toEqual({ ...GIGAAM, language: 'ru' });
    expect(w.view()).toEqual({ lang: 'ru', code: 'ru', model: 'auto' });
  });
  it('English и немецкий → GigaAM: тоже выбирается', () => {
    for (const code of ['en', 'de']) expect(planModel('gigaam', { ...TURBO, language: code })).toEqual({ kind: 'variant', variant: 'ru' });
  });
  it('немецкий → Parakeet: выбирается, язык встреч прежний', async () => {
    const w = world({ ...TURBO, language: 'de' }, [PARAKEET.model]);
    await app.chooseModel('parakeet', w.state.current, w.deps);
    expect(w.state.current).toEqual({ ...PARAKEET, language: 'de' });
  });
  it('GigaAM записана при языке «Оба» (старые данные): нажали её ещё раз - язык станет русским', async () => {
    const w = world({ ...GIGAAM, language: 'ru-en' });
    await app.chooseModel('gigaam', w.state.current, w.deps);
    expect(w.state.current).toEqual({ ...GIGAAM, language: 'ru' });
  });
});

describe('«Другие модели» свёрнуты, пока человек не открыл и не выбрал из них', () => {
  const { othersOpen } = choice;
  it('главная модель: свёрнуто; нажали: открыто', () => {
    expect(othersOpen('gigaam', null)).toBe(false);
    expect(othersOpen('whisper-turbo', true)).toBe(true);
  });
  it('стоит модель из списка: открыто сразу, свернуть можно', () => {
    expect(othersOpen('parakeet', null)).toBe(true);
    expect(othersOpen('whisper-small', false)).toBe(false);
  });
  it('облачная модель оригинала показана своей строкой: список свёрнут', () => {
    expect(othersOpen(null, null)).toBe(false);
  });
});

describe('модель: справа в строке одно', () => {
  const { modelSide } = choice;
  const base = { selected: false, checked: true, ready: false, active: false, percent: 0, canDelete: false, mb: 547 };
  it('не скачана: размер', () => expect(modelSide(base)).toEqual({ kind: 'size', mb: 547 }));
  it('ещё не проверена: ничего (размер не мигает)', () => expect(modelSide({ ...base, checked: false })).toEqual({ kind: 'none' }));
  it('качается: проценты, округлённые и в пределах 0-100', () => {
    expect(modelSide({ ...base, active: true, percent: 41.6 })).toEqual({ kind: 'progress', percent: 42 });
    expect(modelSide({ ...base, active: true, percent: 130 })).toEqual({ kind: 'progress', percent: 100 });
  });
  it('только что скачалась, признак загрузки ещё стоит: «100 %» не висит', () => {
    expect(modelSide({ ...base, active: true, ready: true, percent: 100 })).toEqual({ kind: 'none' });
    expect(modelSide({ ...base, active: true, ready: true, percent: 100, canDelete: true })).toEqual({ kind: 'delete' });
  });
  it('строка «что лучше» совпадает с рекомендованной моделью', () => {
    expect(['ru', 'en', 'ru-en', 'de', 'auto'].map((l) => choice.bestReason(l, choice.recommendedModelId(l, false)))).toEqual(['ru', 'en', 'ru-en', 'any', 'any']);
    expect(choice.bestReason('auto', 'gigaam')).toBe('ru');
    expect(choice.bestReason('ru-en', 'gigaam')).toBe('mostly-ru');
  });
  it('числа карточек: оба языка у каждой модели, на другом языке встреч их нет', () => {
    const ids = ['gigaam', 'whisper-turbo', 'tinyasr'] as const;
    for (const l of ['ru', 'en', 'ru-en', 'auto']) {
      expect(ids.map((id) => choice.modelFigures(id, l, 'gigaam')?.right)).toEqual([{ ru: 91, en: null }, { ru: 90, en: 85 }, { ru: 89, en: 82 }]);
    }
    // У каждой отмечена своя сильная сторона
    for (const l of ['ru', 'en', 'ru-en']) expect(ids.map((id) => choice.modelFigures(id, l, 'gigaam')?.best)).toEqual(['ru', 'en', 'hour']);
    expect(choice.modelFigures('whisper-turbo', 'de', 'whisper-turbo')).toBeNull();
    const minutes = (l: string) => ids.map((id) => choice.modelFigures(id, l, 'gigaam')?.hourMinutes);
    expect(minutes('ru')).toEqual([3, 5, 2]);
    // На двух языках Whisper выбирает язык для каждой фразы: вдвое дольше
    expect(minutes('ru-en')).toEqual([3, 10, 2]);
    expect(choice.modelFigures('parakeet', 'ru', 'gigaam')).toBeNull();
  });
  it('окно смены: что станет лучше, что хуже, сменится ли язык', () => {
    const same = (l: string) => ({ now: l, next: l });
    // Старый Parakeet → GigaAM: русский лучше, английского не станет; времени у Parakeet нет
    expect(choice.switchRows('parakeet', 'gigaam', same('ru'))).toEqual([
      { kind: 'ru', now: 89, next: 91, better: 'next' },
      { kind: 'en', now: 72, next: null, better: 'now' },
    ]);
    // Оба → GigaAM: язык встреч сменится, это видно строкой
    expect(choice.switchRows('whisper-turbo', 'gigaam', { now: 'ru-en', next: 'ru' })).toEqual([
      { kind: 'ru', now: 90, next: 91, better: 'next' },
      { kind: 'en', now: 85, next: null, better: 'now' },
      { kind: 'hour', now: 10, next: 3, better: 'next' },
      { kind: 'language', now: 'ru-en', next: 'ru', better: null },
    ]);
    // Равные значения никого не выделяют
    expect(choice.switchRows('parakeet', 'tinyasr', same('ru'))[0]).toEqual({ kind: 'ru', now: 89, next: 89, better: null });
    // Не мерили, модель неизвестна или язык другой: чисел нет
    expect(choice.switchRows('parakeet', 'whisper-large', same('ru'))).toEqual([]);
    expect(choice.switchRows(null, 'gigaam', same('ru'))).toEqual([]);
    expect(choice.switchRows('parakeet', 'whisper-turbo', { now: 'ru', next: 'de' })).toEqual([{ kind: 'language', now: 'ru', next: 'de', better: null }]);
  });
  it('скачана и не нужна: «Удалить»; нужна: ничего', () => {
    expect(modelSide({ ...base, ready: true, canDelete: true })).toEqual({ kind: 'delete' });
    expect(modelSide({ ...base, ready: true })).toEqual({ kind: 'none' });
  });
  it('выбрана: ничего (ход загрузки и ошибки под описанием)', () => {
    expect(modelSide({ ...base, selected: true, active: true, percent: 10 })).toEqual({ kind: 'none' });
  });
  it('в списке все девять моделей, основные первыми', () => {
    expect(choice.ALL_MODELS).toEqual(['gigaam', 'whisper-turbo', 'tinyasr', 'parakeet', 'whisper-large', 'whisper-medium', 'whisper-small', 'whisper-base', 'whisper-tiny']);
  });
});

describe('«Лёгкая» (TinyASR, 30.12.2026)', () => {
  const LIGHT = { provider: 'gigaam', model: 'tinyasr-en-ru-uk' };
  const { shownModels, deletable } = choice;

  it('записана как GigaAM с другим именем модели, но карточка своя', () => {
    expect(choice.modelIdOf(LIGHT.provider, LIGHT.model)).toBe('tinyasr');
    expect(choice.modelIdOf(GIGAAM.provider, GIGAAM.model)).toBe('gigaam');
    expect(specOf('tinyasr')).toMatchObject({ ...LIGHT, engine: 'tinyasr', mb: 34 });
    // «Авто» и вариант «Русский» остаются за GigaAM
    expect(variantOf(LIGHT.provider, LIGHT.model, 'ru')).toBeNull();
    expect(modelChoiceOf(LIGHT.provider, LIGHT.model, 'ru')).toBe('tinyasr');
  });

  it('предлагается только для русского, английского и обоих', () => {
    for (const lang of ['ru', 'en', 'ru-en']) expect(shownModels(lang, 'gigaam', []).main).toEqual(['gigaam', 'whisper-turbo', 'tinyasr']);
    for (const lang of ['auto', 'de', 'uk', null]) expect(shownModels(lang, 'whisper-turbo', []).main).toEqual(['gigaam', 'whisper-turbo']);
  });

  it('Parakeet и Whisper Tiny не предлагаются там, где TinyASR точнее', () => {
    expect(shownModels('ru', 'gigaam', []).others).toEqual(['whisper-large', 'whisper-medium', 'whisper-small', 'whisper-base']);
    // Немецкая встреча: TinyASR не поможет, выбор прежний
    expect(shownModels('de', 'whisper-turbo', []).others).toEqual([...choice.OTHER_MODELS]);
  });

  it('у кого они выбраны или скачаны, у того остаются', () => {
    expect(shownModels('ru', 'parakeet', []).others).toContain('parakeet');
    expect(shownModels('ru', 'whisper-tiny', []).others).toContain('whisper-tiny');
    expect(shownModels('ru', 'gigaam', ['parakeet']).others).toContain('parakeet');
    // И язык они меняют как раньше
    expect(planLanguage({ ...PARAKEET, language: 'ru' }, 'en')).toEqual({ kind: 'language', language: 'en' });
  });

  it('выбор не меняет язык, смена языка внутри русского и английского не меняет модель', () => {
    expect(planModel('tinyasr', { ...GIGAAM, language: 'ru' })).toMatchObject({ kind: 'manual', spec: LIGHT });
    expect(planModel('gigaam', { ...LIGHT, language: 'ru' })).toEqual({ kind: 'variant', variant: 'ru' });
    for (const lang of ['en', 'ru-en']) expect(planLanguage({ ...LIGHT, language: 'ru' }, lang)).toEqual({ kind: 'language', language: lang });
  });

  it('язык встреч стал немецким: «Авто» и карточка с причиной', () => {
    expect(planLanguage({ ...LIGHT, language: 'ru' }, 'de')).toMatchObject({ kind: 'reset', from: 'tinyasr', reason: 'onlyRuEn' });
  });

  it('не удаляется, пока пишет черновик', () => {
    const ctx = (s: Speech) => ({ current: s, shown: s, recording: false, recommended: 'gigaam' as const });
    expect(deletable('tinyasr', specOf('tinyasr'), ctx({ ...GIGAAM, language: 'ru' }))).toBe(false);
    expect(deletable('tinyasr', specOf('tinyasr'), ctx({ ...TURBO, language: 'de' }))).toBe(true);
  });

  it('английскую встречу «Лёгкая» пишет сама: определитель и перераспознавание не нужны', () => {
    expect(wantsGuard(LIGHT.provider, LIGHT.model, 'ru')).toBe(true);
    expect(wantsGuard(LIGHT.provider, LIGHT.model, 'ru-en')).toBe(true);
    expect(wantsGuard(LIGHT.provider, LIGHT.model, 'en')).toBe(false);
    expect(wantsGuard(TURBO.provider, TURBO.model, 'ru')).toBe(false);
    const tally = { en_seconds: 900, ru_seconds: 100, unsure_seconds: 0, en_chunks: 90, judged_chunks: 100, guard_ready: true, heard: true };
    expect(shouldSwitch(tally, variantOf(LIGHT.provider, LIGHT.model, 'ru'))).toBe(false);
  });
});

describe('спросить перед загрузкой: какая модель понадобится (владелец 28.12.2026)', () => {
  const spec = (plan: ReturnType<typeof planModel>, current: Parameters<typeof planModel>[1]) => choice.specOfPlan(plan, current)?.model ?? null;
  it('выбор модели', () => {
    const cur = { ...TURBO, language: 'ru' };
    expect(spec(planModel('gigaam', cur), cur)).toBe(GIGAAM.model);
    expect(spec(planModel('parakeet', cur), cur)).toBe(PARAKEET.model);
    expect(spec(planModel('whisper-turbo', cur), cur)).toBe(null); // уже распознаёт
  });
  it('смена языка: движок меняется - модель, тот же движок - спрашивать нечего', () => {
    const giga = { ...GIGAAM, language: 'ru' };
    const turbo = { ...TURBO, language: 'en' };
    expect(spec(choice.planLanguage(giga, 'en'), giga)).toBe(TURBO.model);
    expect(spec(choice.planLanguage(turbo, 'ru'), turbo)).toBe(GIGAAM.model);
    expect(spec(choice.planLanguage(turbo, 'de'), turbo)).toBe(null);
    expect(spec(choice.planLanguage(turbo, 'en'), turbo)).toBe(null);
  });
  it('качать не стали, нынешняя язык понимает: меняется только язык', async () => {
    const w = world({ ...TURBO, language: 'en' });
    app.chooseLanguageOnly('ru', w.deps);
    expect(w.state.current).toEqual({ ...TURBO, language: 'ru' });
    expect(w.state.pending).toBeNull();
  });
});
