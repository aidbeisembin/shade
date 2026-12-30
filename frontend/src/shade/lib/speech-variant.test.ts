// Вариант языка встреч, предложение GigaAM, загрузка модели варианта (bun test src/shade).
// Ядро подставлено через setSpeechBackendForTest: команды и события как у Tauri.
import { beforeEach, describe, expect, it, mock } from 'bun:test';

// Настоящие события Tauri не нужны (ядро подставляется ниже), а подмена core из
// crash-recovery.test.ts в том же процессе ломает их загрузку: ставим заглушку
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

const variant = await import('./speech-variant');
const model = await import('./speech-model');
const sw = await import('./speech-switch');
const {
  DEFAULT_MEETING_LANGS,
  RU_EN_LANG,
  SPEECH_VARIANTS,
  GIGAAM_PROVIDER,
  GIGAAM_SPEC,
  WHISPER_PROVIDER,
  WHISPER_TURBO_SPEC,
  wantsDraft,
  defaultVariant,
  fallbackKind,
  langsOfLanguage,
  langsOfVariant,
  modelOf,
  readOfferAnswer,
  saveOfferAnswer,
  shouldOfferGigaam,
  targetOf,
  toggleLang,
  variantOf,
  variantOfLangs,
} = variant;

/** Ядро для теста: статус моделей, журнал команд, ручная отправка событий. */
function fakeCore(initial: Record<string, unknown> = {}, deleteFails = false) {
  const status: Record<string, unknown> = { ...initial };
  const calls: string[] = [];
  const handlers = new Map<string, ((e: { payload: unknown }) => void)[]>();
  const emit = (event: string, payload: unknown) => (handlers.get(event) ?? []).forEach((h) => h({ payload }));
  model.setSpeechBackendForTest({
    invoke: (async (cmd: string, args?: Record<string, unknown>) => {
      calls.push(args?.modelName ? `${cmd}:${args.modelName}` : cmd);
      if (cmd.endsWith('_get_available_models')) return Object.entries(status).map(([name, s]) => ({ name, status: s }));
      if (cmd.endsWith('_download_model')) return new Promise(() => undefined); // ждёт конца загрузки
      if (cmd.endsWith('_delete_corrupted_model')) {
        if (deleteFails) throw new Error('Failed to delete model: permission denied');
        status[String(args?.modelName)] = 'Missing';
      }
      return undefined;
    }) as never,
    listen: (async (event: string, handler: (e: { payload: unknown }) => void) => {
      handlers.set(event, [...(handlers.get(event) ?? []), handler]);
      return () => undefined;
    }) as never,
  });
  return { status, calls, emit };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  store.clear();
  model.resetSpeechModelsForTest();
  sw.resetPendingForTest();
});

describe('вариант языка встреч', () => {
  it('новая установка по языку интерфейса: русский: «Русский» (GigaAM), английский: «English» (Whisper Turbo)', () => {
    expect(DEFAULT_MEETING_LANGS).toEqual({ ru: { ru: true, en: false }, en: { ru: false, en: true } });
    expect(defaultVariant('ru')).toBe('ru');
    expect(modelOf(defaultVariant('ru'))).toBe(GIGAAM_SPEC);
    expect(defaultVariant('en')).toBe('en');
    expect(targetOf(defaultVariant('en'), 'ru')).toEqual({ provider: 'localWhisper', model: 'large-v3-turbo-q5_0', language: 'en' });
    // Нет языка интерфейса или незнакомый: как английский
    expect(defaultVariant(null)).toBe('en');
  });
  it('варианты: движок и язык', () => {
    expect(targetOf('ru', 'en')).toEqual({ provider: 'gigaam', model: 'gigaam-v3-e2e-rnnt', language: 'ru' });
    expect(targetOf('ru-terms', 'auto')).toEqual({ provider: 'localWhisper', model: 'large-v3-turbo-q5_0', language: 'ru' });
    // «Английский и другие» сохраняет выбранный раньше язык, с русского уходит на английский
    expect(targetOf('other', 'auto').language).toBe('auto');
    expect(targetOf('other', 'de').language).toBe('de');
    expect(targetOf('other', 'ru').language).toBe('en');
  });
  it('вариант по сохранённым настройкам; ручной выбор вариантом не считается', () => {
    expect(variantOf('gigaam', 'gigaam-v3-e2e-rnnt', 'ru')).toBe('ru');
    expect(variantOf('localWhisper', 'large-v3-turbo-q5_0', 'ru')).toBe('ru-terms');
    expect(variantOf('localWhisper', 'large-v3-turbo-q5_0', 'auto')).toBe('other');
    expect(variantOf('parakeet', 'parakeet-tdt-0.6b-v3-int8', 'ru')).toBeNull();
    expect(variantOf('localWhisper', 'large-v3', 'ru')).toBeNull();
  });
  it('причина замены GigaAM из ядра; незнакомая считается отказом загрузки', () => {
    expect(fallbackKind('missing')).toBe('missing');
    expect(fallbackKind('damaged')).toBe('damaged');
    expect(fallbackKind('downloading')).toBe('downloading');
    expect(fallbackKind('что-то новое')).toBe('load_failed');
  });
});

describe('предложение GigaAM тем, кто обновился с beta.4', () => {
  const base = { answer: null, provider: 'parakeet', language: 'ru', onboarded: true, recording: false };
  it('язык встреч русский, GigaAM не выбрана: показать', () => {
    expect(shouldOfferGigaam(base)).toBe(true);
    expect(shouldOfferGigaam({ ...base, provider: 'localWhisper' })).toBe(true);
  });
  it('не показывать: английский язык встреч, уже GigaAM, идёт запись, нет настроек ядра', () => {
    expect(shouldOfferGigaam({ ...base, language: 'en' })).toBe(false);
    expect(shouldOfferGigaam({ ...base, provider: 'gigaam' })).toBe(false);
    expect(shouldOfferGigaam({ ...base, recording: true })).toBe(false);
    expect(shouldOfferGigaam({ ...base, provider: null })).toBe(false);
  });
  it('один раз: отказ, согласие и выбор на первом запуске запоминаются', () => {
    for (const answer of ['declined', 'accepted', 'onboarding'] as const) {
      store.clear();
      saveOfferAnswer(answer);
      expect(readOfferAnswer()).toBe(answer);
      expect(shouldOfferGigaam({ ...base, answer: readOfferAnswer() })).toBe(false);
    }
  });
});

describe('смена варианта ждёт модель', () => {
  const onTurbo = { provider: 'localWhisper', model: 'large-v3-turbo-q5_0', language: 'ru' };

  it('тот же движок: только язык, без загрузки', () => {
    expect(sw.planChoice('other', onTurbo)).toEqual({ kind: 'language', language: 'en' });
    expect(sw.planChoice('ru-terms', onTurbo)).toEqual({ kind: 'nothing' });
  });
  it('«Русский»: ожидание и загрузка только GigaAM; до неё распознаёт прежний', async () => {
    const core = fakeCore({ [GIGAAM_SPEC.model]: 'Missing' });
    const plan = sw.chooseVariant('ru', onTurbo);
    expect(plan.kind).toBe('wait');
    await tick();
    expect(core.calls).toContain('gigaam_download_model:gigaam-v3-e2e-rnnt');
    expect(core.calls.some((c) => c.startsWith('whisper_download_model'))).toBe(false);
    expect(sw.readPending()?.variant).toBe('ru');
    // Ожидание переживает перезапуск окна (localStorage)
    expect(JSON.parse(store.get(sw.PENDING_KEY) ?? '{}').variant).toBe('ru');
    expect(sw.targetForPending(sw.readPending()!, onTurbo)).toEqual({ provider: 'gigaam', model: 'gigaam-v3-e2e-rnnt', language: 'ru' });
  });
  it('передумал до конца загрузки: ненужная загрузка отменяется, ожидание снято', async () => {
    const core = fakeCore({ [GIGAAM_SPEC.model]: 'Missing' });
    sw.chooseVariant('ru', onTurbo);
    await tick();
    core.emit('gigaam-model-download-progress', { modelName: GIGAAM_SPEC.model, progress: 10 });
    sw.chooseVariant('ru-terms', onTurbo);
    expect(core.calls).toContain('gigaam_cancel_download:gigaam-v3-e2e-rnnt');
    expect(sw.readPending()).toBeNull();
    // Отменили сами: это не ошибка загрузки
    core.emit('gigaam-model-download-progress', { modelName: GIGAAM_SPEC.model, progress: 0, status: 'cancelled' });
    expect(model.peekSpeechModelForTest(GIGAAM_SPEC.model).error).toBe(false);
  });
  it('выбрали движок вручную, пока ждали: ожидание устарело', () => {
    const p = { variant: 'ru' as const, from: 'localWhisper/large-v3-turbo-q5_0' };
    expect(sw.isStale(p, onTurbo)).toBe(false);
    expect(sw.isStale(p, { ...onTurbo, provider: 'parakeet', model: 'parakeet-tdt-0.6b-v3-int8' })).toBe(true);
    expect(sw.isStale(p, { ...onTurbo, provider: 'gigaam', model: 'gigaam-v3-e2e-rnnt' })).toBe(false);
  });
});

describe('«Русский и английский»', () => {
  const onTurbo = { provider: 'localWhisper', model: 'large-v3-turbo-q5_0', language: 'ru' };

  it('четвёртый вариант: Whisper Turbo с новым значением языка ru-en', () => {
    expect(SPEECH_VARIANTS).toEqual(['ru', 'ru-terms', 'ru-en', 'en', 'other']);
    expect(targetOf('ru-en', 'auto')).toEqual({ provider: 'localWhisper', model: 'large-v3-turbo-q5_0', language: RU_EN_LANG });
    expect(variantOf('localWhisper', 'large-v3-turbo-q5_0', RU_EN_LANG)).toBe('ru-en');
    expect(variantOf('localWhisper', 'large-v3-turbo', RU_EN_LANG)).toBe('ru-en');
    // Прежние значения как раньше
    expect(variantOf('localWhisper', 'large-v3-turbo-q5_0', 'ru')).toBe('ru-terms');
    expect(variantOf('localWhisper', 'large-v3-turbo-q5_0', 'en')).toBe('en');
    // Не Turbo или не Whisper: выбрано вручную, как у других вариантов
    expect(variantOf('parakeet', 'parakeet-tdt-0.6b-v3-int8', RU_EN_LANG)).toBeNull();
  });
  it('с Whisper-варианта и обратно: только язык, без загрузки; на «Английский» и «Другой язык» с ru-en уходит английский', () => {
    expect(sw.planChoice('ru-en', onTurbo)).toEqual({ kind: 'language', language: RU_EN_LANG });
    const onRuEn = { ...onTurbo, language: RU_EN_LANG };
    expect(sw.planChoice('ru-en', onRuEn)).toEqual({ kind: 'nothing' });
    expect(sw.planChoice('ru-terms', onRuEn)).toEqual({ kind: 'language', language: 'ru' });
    expect(sw.planChoice('other', onRuEn)).toEqual({ kind: 'language', language: 'en' });
    expect(sw.planChoice('en', onRuEn)).toEqual({ kind: 'language', language: 'en' });
  });
  it('у полной Turbo модель остаётся полной', () => {
    expect(targetOf('ru-en', 'auto', 'large-v3-turbo').model).toBe('large-v3-turbo');
    expect(modelOf('ru-en', 'large-v3-turbo').mb).toBe(1549);
  });
  it('с GigaAM: ждёт Whisper Turbo; предложения GigaAM нет', () => {
    expect(sw.planChoice('ru-en', { provider: 'gigaam', model: 'gigaam-v3-e2e-rnnt', language: 'ru' }).kind).toBe('wait');
    expect(shouldOfferGigaam({ answer: null, provider: 'localWhisper', language: RU_EN_LANG, onboarded: true, recording: false })).toBe(false);
  });
});

describe('обновление у того, кто выбрал полную Turbo (1,5 ГБ)', () => {
  // Настройки как у владельца до beta.5: localWhisper / large-v3-turbo, язык «Определять сам»
  const onFull = { provider: 'localWhisper', model: 'large-v3-turbo', language: 'auto' };

  it('вариант виден, ничего не меняется и не качается', async () => {
    const core = fakeCore({ 'large-v3-turbo': 'Available', [WHISPER_TURBO_SPEC.model]: 'Missing' });
    expect(variantOf(onFull.provider, onFull.model, onFull.language)).toBe('other');
    expect(sw.planChoice('other', onFull)).toEqual({ kind: 'nothing' });
    // Язык встреч не русский: предложения GigaAM нет
    expect(shouldOfferGigaam({ answer: null, provider: onFull.provider, language: onFull.language, onboarded: true, recording: false })).toBe(false);
    await tick();
    expect(core.calls.some((c) => c.includes('_download_model'))).toBe(false);
  });
  it('смена на «Русский с английскими терминами»: только язык, модель остаётся полной', async () => {
    const core = fakeCore({ 'large-v3-turbo': 'Available', [WHISPER_TURBO_SPEC.model]: 'Missing' });
    expect(sw.chooseVariant('ru-terms', onFull)).toEqual({ kind: 'language', language: 'ru' });
    await tick();
    expect(core.calls.some((c) => c.includes('_download_model'))).toBe(false);
    expect(targetOf('ru-terms', 'auto', onFull.model).model).toBe('large-v3-turbo');
    expect(modelOf('other', onFull.model).mb).toBe(1549);
  });
});

describe('загрузка модели варианта', () => {
  it('первый запуск: качается только модель варианта, ход приходит событиями', async () => {
    const core = fakeCore({ [WHISPER_TURBO_SPEC.model]: 'Missing' });
    await model.ensureSpeechModel(WHISPER_TURBO_SPEC);
    expect(core.calls).toEqual(['whisper_init', 'whisper_get_available_models', 'whisper_download_model:large-v3-turbo-q5_0']);
    expect(core.calls.some((c) => c.includes('parakeet'))).toBe(false);
    core.emit('model-download-progress', { modelName: WHISPER_TURBO_SPEC.model, progress: 40 });
    expect(model.peekSpeechModelForTest(WHISPER_TURBO_SPEC.model).percent).toBe(40);
    core.emit('model-download-complete', { modelName: WHISPER_TURBO_SPEC.model });
    expect(model.peekSpeechModelForTest(WHISPER_TURBO_SPEC.model).ready).toBe(true);
  });
  it('скачалась событием, а список ядра ещё старый: проверка не откатывает «скачана»', async () => {
    const core = fakeCore({ small: 'Missing' });
    const small = { engine: 'whisper' as const, provider: 'localWhisper' as const, model: 'small', mb: 466 };
    await model.ensureSpeechModel(small);
    core.emit('model-download-complete', { modelName: 'small' });
    expect(await model.checkSpeechModel(small)).toBe(true);
    expect(model.peekSpeechModelForTest('small').ready).toBe(true);
  });
  it('Parakeet качается своими командами и событиями (ручной выбор в «Другие модели»)', async () => {
    const core = fakeCore({ 'parakeet-tdt-0.6b-v3-int8': 'Missing' });
    const parakeet = { engine: 'parakeet' as const, provider: 'parakeet' as const, model: 'parakeet-tdt-0.6b-v3-int8', mb: 670 };
    await model.ensureSpeechModel(parakeet);
    expect(core.calls).toEqual(['parakeet_init', 'parakeet_get_available_models', 'parakeet_download_model:parakeet-tdt-0.6b-v3-int8']);
    core.emit('parakeet-model-download-complete', { modelName: parakeet.model });
    expect(model.peekSpeechModelForTest(parakeet.model).ready).toBe(true);
  });
  it('«Удалить»: команда ядра своего движка, после неё модель не скачана (размер снова виден)', async () => {
    const parakeet = { engine: 'parakeet' as const, provider: 'parakeet' as const, model: 'parakeet-tdt-0.6b-v3-int8', mb: 670 };
    const small = { engine: 'whisper' as const, provider: 'localWhisper' as const, model: 'small', mb: 466 };
    for (const [spec, cmd] of [
      [GIGAAM_SPEC, 'gigaam_delete_corrupted_model'],
      [parakeet, 'parakeet_delete_corrupted_model'],
      [small, 'whisper_delete_corrupted_model'],
    ] as const) {
      model.resetSpeechModelsForTest();
      const core = fakeCore({ [spec.model]: 'Available' });
      expect(await model.checkSpeechModel(spec)).toBe(true);
      await model.deleteSpeechModel(spec);
      expect(core.calls).toContain(`${cmd}:${spec.model}`);
      expect(model.peekSpeechModelForTest(spec.model).ready).toBe(false);
      expect(await model.checkSpeechModel(spec)).toBe(false);
    }
  });
  it('«Удалить» после события «скачана» в этом запуске: модель не считается скачанной', async () => {
    const core = fakeCore({ small: 'Missing' });
    const small = { engine: 'whisper' as const, provider: 'localWhisper' as const, model: 'small', mb: 466 };
    await model.ensureSpeechModel(small);
    core.emit('model-download-complete', { modelName: 'small' });
    core.status.small = 'Available';
    await model.deleteSpeechModel(small);
    expect(await model.checkSpeechModel(small)).toBe(false);
  });
  it('«Удалить» ядро отказало: ошибка наверх, модель остаётся скачанной', async () => {
    fakeCore({ [GIGAAM_SPEC.model]: 'Available' }, true);
    expect(await model.checkSpeechModel(GIGAAM_SPEC)).toBe(true);
    await expect(model.deleteSpeechModel(GIGAAM_SPEC)).rejects.toThrow('permission denied');
    expect(model.peekSpeechModelForTest(GIGAAM_SPEC.model).ready).toBe(true);
  });
  it('модель уже скачана: загрузка не начинается', async () => {
    const core = fakeCore({ [WHISPER_TURBO_SPEC.model]: 'Available' });
    await model.ensureSpeechModel(WHISPER_TURBO_SPEC);
    expect(core.calls.some((c) => c.includes('download'))).toBe(false);
  });
  it('нет сети или обрыв: ошибка, «Повторить» качает снова (ядро докачивает с места)', async () => {
    const core = fakeCore({ [GIGAAM_SPEC.model]: 'Missing' });
    await model.ensureSpeechModel(GIGAAM_SPEC);
    core.emit('gigaam-model-download-error', { modelName: GIGAAM_SPEC.model, error: 'network unreachable' });
    expect(model.peekSpeechModelForTest(GIGAAM_SPEC.model)).toMatchObject({ error: true, ready: false });
    model.retrySpeechModel(GIGAAM_SPEC);
    expect(model.peekSpeechModelForTest(GIGAAM_SPEC.model).error).toBe(false);
    expect(core.calls.filter((c) => c === 'gigaam_download_model:gigaam-v3-e2e-rnnt').length).toBe(2);
  });
  it('повторный вызов не начинает вторую загрузку', async () => {
    const core = fakeCore({ [GIGAAM_SPEC.model]: 'Missing' });
    await model.ensureSpeechModel(GIGAAM_SPEC);
    await model.ensureSpeechModel(GIGAAM_SPEC);
    expect(core.calls.filter((c) => c.startsWith('gigaam_download_model')).length).toBe(1);
  });
});

describe('«Языки встреч»: отметки вместо вариантов', () => {
  const onGigaam = { provider: 'gigaam', model: 'gigaam-v3-e2e-rnnt', language: 'ru' };
  const onTurbo = (language: string) => ({ provider: 'localWhisper', model: 'large-v3-turbo-q5_0', language });

  it('правило: только русский: GigaAM; русский и английский: ru-en; только английский: en', () => {
    expect(variantOfLangs({ ru: true, en: false })).toBe('ru');
    expect(variantOfLangs({ ru: true, en: true })).toBe('ru-en');
    expect(variantOfLangs({ ru: false, en: true })).toBe('en');
    expect(targetOf(variantOfLangs({ ru: true, en: true }), 'ru')).toEqual({ provider: 'localWhisper', model: 'large-v3-turbo-q5_0', language: RU_EN_LANG });
  });
  it('последнюю отметку снять нельзя, остальные переключаются', () => {
    expect(toggleLang({ ru: true, en: false }, 'ru')).toEqual({ ru: true, en: false });
    expect(toggleLang({ ru: true, en: false }, 'en')).toEqual({ ru: true, en: true });
    expect(toggleLang({ ru: true, en: true }, 'ru')).toEqual({ ru: false, en: true });
  });
  it('отметки сохранённых настроек: «Русский с английскими терминами» отметкой «Русский», другой язык без отметок', () => {
    expect(langsOfVariant('ru')).toEqual({ ru: true, en: false });
    expect(langsOfVariant('ru-terms')).toEqual({ ru: true, en: false });
    expect(langsOfVariant('ru-en')).toEqual({ ru: true, en: true });
    expect(langsOfVariant('en')).toEqual({ ru: false, en: true });
    expect(langsOfVariant('other')).toBeNull();
    // Движок выбран вручную (Parakeet): отметки по языку встреч
    expect(langsOfLanguage('ru')).toEqual({ ru: true, en: false });
    expect(langsOfLanguage(RU_EN_LANG)).toEqual({ ru: true, en: true });
    expect(langsOfLanguage('auto')).toBeNull();
  });
  it('отметить English на GigaAM: ждёт Whisper Turbo, до готовности распознаёт GigaAM', () => {
    const plan = sw.planChoice(variantOfLangs({ ru: true, en: true }), onGigaam);
    expect(plan).toEqual({ kind: 'wait', pending: { variant: 'ru-en', from: 'gigaam/gigaam-v3-e2e-rnnt' } });
  });
  it('снять «Русский» на ru-en: только язык en, без загрузки', () => {
    expect(sw.planChoice(variantOfLangs({ ru: false, en: true }), onTurbo(RU_EN_LANG))).toEqual({ kind: 'language', language: 'en' });
  });
  it('«Выбирать по языкам» у «Русского с английскими терминами»: ждёт GigaAM', () => {
    expect(sw.planChoice(variantOfLangs(langsOfVariant('ru-terms')!), onTurbo('ru')).kind).toBe('wait');
  });
  it('«Другой язык речи» в «Дополнительно»: на Turbo сразу, с GigaAM ожидание помнит язык', () => {
    expect(sw.planChoice('other', onTurbo('ru'), 'de')).toEqual({ kind: 'language', language: 'de' });
    expect(sw.planChoice('other', onTurbo('de'), 'de')).toEqual({ kind: 'nothing' });
    expect(sw.planChoice('other', onTurbo('de'), 'auto')).toEqual({ kind: 'language', language: 'auto' });
    const plan = sw.planChoice('other', onGigaam, 'de');
    expect(plan).toEqual({ kind: 'wait', pending: { variant: 'other', from: 'gigaam/gigaam-v3-e2e-rnnt', language: 'de' } });
    if (plan.kind !== 'wait') throw new Error('wait');
    expect(sw.targetForPending(plan.pending, onGigaam)).toEqual({ provider: 'localWhisper', model: 'large-v3-turbo-q5_0', language: 'de' });
  });
  it('ожидание с языком переживает перезапуск, испорченный язык отбрасывается', () => {
    store.set(sw.PENDING_KEY, JSON.stringify({ variant: 'other', from: 'gigaam/x', language: 'de' }));
    expect(sw.readPending()).toEqual({ variant: 'other', from: 'gigaam/x', language: 'de' });
    sw.resetPendingForTest();
    store.set(sw.PENDING_KEY, JSON.stringify({ variant: 'en', from: 'gigaam/x', language: 5 }));
    expect(sw.readPending()).toEqual({ variant: 'en', from: 'gigaam/x' });
  });
});

describe('черновик живого текста', () => {
  it('только русский и английский; GigaAM пишет по-русски при любом языке', () => {
    for (const lang of ['ru', 'en', RU_EN_LANG]) expect(wantsDraft(WHISPER_PROVIDER, lang)).toBe(true);
    for (const lang of ['kk', 'de', 'auto', '', null, undefined]) {
      expect(wantsDraft(WHISPER_PROVIDER, lang)).toBe(false);
      expect(wantsDraft(GIGAAM_PROVIDER, lang)).toBe(true);
    }
  });
});
