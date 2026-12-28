// «Чем делать итоги» (чистка настроек 04.12.2026, таблица случаев PR #79): готов ли выбор, какая модель,
// что уходит в ядро, отказ ядра. bun test src/shade.
import { describe, expect, test } from 'bun:test';
import {
  bestFirst,
  builtinSide,
  builtinTitle,
  draftStatus,
  EMPTY_CUSTOM,
  leavesMac,
  modelsFor,
  needsKey,
  pickModel,
  PROVIDERS,
  sameAsSaved,
  savePayload,
  validUrl,
  type SummaryDraft,
} from './summary-setup';
import { readModelMap, saveSummarySetup, type SaveDeps } from './summary-setup-app';
import { graduateImport } from './beta-graduation';

const draft = (patch: Partial<SummaryDraft> = {}): SummaryDraft => ({ provider: 'builtin-ai', model: 'gemma3:1b', apiKey: '', ollamaEndpoint: '', custom: EMPTY_CUSTOM, ...patch });

describe('готов ли выбор', () => {
  test('встроенная с моделью: готов', () => expect(draftStatus(draft())).toBe('ready'));
  test('встроенная без скачанной модели: выберите модель', () => expect(draftStatus(draft({ model: '' }))).toBe('needModel'));
  test('облако без ключа: введите ключ (у всех четырёх)', () => {
    for (const provider of ['claude', 'openai', 'groq', 'openrouter'] as const) expect(draftStatus(draft({ provider, model: 'm' }))).toBe('needKey');
  });
  test('облако с ключом из пробелов: всё ещё нужен ключ', () => expect(draftStatus(draft({ provider: 'claude', model: 'm', apiKey: '   ' }))).toBe('needKey'));
  test('облако с ключом и моделью: готов', () => expect(draftStatus(draft({ provider: 'openai', model: 'gpt-4o', apiKey: 'k' }))).toBe('ready'));
  test('Ollama: пустой адрес допустим, кривой нет', () => {
    expect(draftStatus(draft({ provider: 'ollama', model: 'llama3.2:3b' }))).toBe('ready');
    expect(draftStatus(draft({ provider: 'ollama', model: 'llama3.2:3b', ollamaEndpoint: 'localhost:11434' }))).toBe('badEndpoint');
  });
  test('свой сервер: адрес, потом модель; ключ не обязателен', () => {
    expect(draftStatus(draft({ provider: 'custom-openai' }))).toBe('needEndpoint');
    expect(draftStatus(draft({ provider: 'custom-openai', custom: { ...EMPTY_CUSTOM, endpoint: 'ftp://x' } }))).toBe('badEndpoint');
    expect(draftStatus(draft({ provider: 'custom-openai', custom: { ...EMPTY_CUSTOM, endpoint: 'http://localhost:8000/v1' } }))).toBe('needModel');
    expect(draftStatus(draft({ provider: 'custom-openai', custom: { ...EMPTY_CUSTOM, endpoint: 'http://localhost:8000/v1', model: 'llama' } }))).toBe('ready');
  });
  test('адрес: только http и https', () => {
    expect(validUrl('https://api.example.com')).toBe(true);
    expect(validUrl('file:///etc')).toBe(false);
    expect(validUrl('')).toBe(false);
  });
});

describe('способы и куда уходит текст', () => {
  test('семь способов, встроенная первой, свой сервер последним', () => {
    expect(PROVIDERS).toEqual(['builtin-ai', 'ollama', 'claude', 'openai', 'groq', 'openrouter', 'custom-openai']);
  });
  test('ключ нужен только облаку', () => {
    expect(PROVIDERS.filter(needsKey)).toEqual(['claude', 'openai', 'groq', 'openrouter']);
  });
  test('текст уходит с Mac у облака и своего сервера', () => {
    expect(PROVIDERS.filter(leavesMac)).toEqual(['claude', 'openai', 'groq', 'openrouter', 'custom-openai']);
  });
});

describe('какая модель', () => {
  test('список ядра не пришёл: запасной у OpenAI, Claude, Groq; у остальных пусто', () => {
    expect(modelsFor('openai', null)[0]).toBe('gpt-4o');
    expect(modelsFor('claude', [])[0]).toBe('claude-sonnet-4-5-20250929');
    expect(modelsFor('openrouter', null)).toEqual([]);
    expect(modelsFor('ollama', ['a'])).toEqual(['a']);
  });
  test('смена способа: запомненная модель, если она в списке; иначе первая', () => {
    expect(pickModel('openai', ['gpt-4o', 'o3'], { openai: 'o3' })).toBe('o3');
    expect(pickModel('openai', ['gpt-4o', 'o3'], { openai: 'gone' })).toBe('gpt-4o');
  });
  test('список ещё не пришёл (Ollama): запомненная', () => {
    expect(pickModel('ollama', [], { ollama: 'llama3.2:3b' })).toBe('llama3.2:3b');
    expect(pickModel('ollama', [], {})).toBe('');
  });
  test('встроенная: только скачанная', () => {
    expect(pickModel('builtin-ai', [], { 'builtin-ai': 'gemma3:4b' }, ['gemma3:1b'])).toBe('gemma3:1b');
    expect(pickModel('builtin-ai', [], { 'builtin-ai': 'gemma3:4b' }, ['gemma3:1b', 'gemma3:4b'])).toBe('gemma3:4b');
    expect(pickModel('builtin-ai', [], {}, [])).toBe('');
  });
  test('название встроенной без пометки в скобках', () => {
    expect(builtinTitle('Gemma 3 1B (Fast)')).toBe('Gemma 3 1B');
    expect(builtinTitle('Qwen')).toBe('Qwen');
  });
  test('встроенная: справа одно действие', () => {
    expect(builtinSide('not_downloaded', false)).toBe('download');
    expect(builtinSide('error', false)).toBe('download');
    expect(builtinSide('corrupted', true)).toBe('download');
    expect(builtinSide('downloading', false)).toBe('cancel');
    expect(builtinSide('available', false)).toBe('delete');
    expect(builtinSide('available', true)).toBe('none');
  });
});

describe('что уходит в ядро', () => {
  test('облако: ключ уходит, адреса Ollama нет', () => {
    const { config, customArgs } = savePayload(draft({ provider: 'claude', model: ' claude-x ', apiKey: ' k ', ollamaEndpoint: 'http://o' }), 'large-v3');
    expect(config).toEqual({ provider: 'claude', model: 'claude-x', whisperModel: 'large-v3', apiKey: 'k', ollamaEndpoint: null });
    expect(customArgs).toBeNull();
  });
  test('встроенная и Ollama: ключа нет; у Ollama пустой адрес - null', () => {
    expect(savePayload(draft({ apiKey: 'leftover' }), 'w').config.apiKey).toBeNull();
    expect(savePayload(draft({ provider: 'ollama', model: 'm' }), 'w').config.ollamaEndpoint).toBeNull();
    expect(savePayload(draft({ provider: 'ollama', model: 'm', ollamaEndpoint: ' http://h:1 ' }), 'w').config.ollamaEndpoint).toBe('http://h:1');
  });
  test('свой сервер: модель из его поля, тонкие настройки сохраняются как были', () => {
    const custom = { endpoint: 'http://s/v1', model: 'llama', apiKey: '', maxTokens: 4096, temperature: 0.2, topP: null };
    const { config, customArgs } = savePayload(draft({ provider: 'custom-openai', model: 'old', custom }), 'w');
    expect(config.model).toBe('llama');
    expect(customArgs).toEqual({ endpoint: 'http://s/v1', apiKey: null, model: 'llama', maxTokens: 4096, temperature: 0.2, topP: null });
  });
  test('совпадает с сохранённым: в ядро не уходит; другой адрес Ollama - уходит', () => {
    const saved = { provider: 'ollama' as const, model: 'm', whisperModel: 'w', ollamaEndpoint: null };
    expect(sameAsSaved(draft({ provider: 'ollama', model: 'm' }), saved)).toBe(true);
    expect(sameAsSaved(draft({ provider: 'ollama', model: 'm', ollamaEndpoint: 'http://h' }), saved)).toBe(false);
    expect(sameAsSaved(draft({ provider: 'ollama', model: 'm' }), null)).toBe(false);
  });
});

function deps(fail?: string) {
  const calls: { cmd: string; args?: Record<string, unknown> }[] = [];
  const events: unknown[] = [];
  const store = new Map<string, string>();
  const d: SaveDeps = {
    invoke: async (cmd, args) => {
      calls.push({ cmd, args });
      if (cmd === fail) throw new Error('database is locked');
      return null;
    },
    emit: async (_e, payload) => void events.push(payload),
    storage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => void store.set(k, v) },
  };
  return { d, calls, events, store };
}

describe('запись в ядро и отказ', () => {
  test('облако: api_save_model_config, память модели, событие', async () => {
    const w = deps();
    await saveSummarySetup(draft({ provider: 'openai', model: 'gpt-4o', apiKey: 'k' }), 'large-v3', w.d);
    expect(w.calls.map((c) => c.cmd)).toEqual(['api_save_model_config']);
    expect(JSON.parse(w.store.get('providerModelMap')!)).toEqual({ openai: 'gpt-4o' });
    expect(w.events).toHaveLength(1);
  });
  test('свой сервер: сначала его настройки, потом выбор; в событии его поля', async () => {
    const w = deps();
    await saveSummarySetup(draft({ provider: 'custom-openai', custom: { ...EMPTY_CUSTOM, endpoint: 'http://s', model: 'm' } }), 'w', w.d);
    expect(w.calls.map((c) => c.cmd)).toEqual(['api_save_custom_openai_config', 'api_save_model_config']);
    expect((w.events[0] as Record<string, unknown>).customOpenAIEndpoint).toBe('http://s');
  });
  test('ядро отказало: ошибка наверх, память модели и событие не тронуты', async () => {
    const w = deps('api_save_model_config');
    await expect(saveSummarySetup(draft({ provider: 'groq', model: 'g', apiKey: 'k' }), 'w', w.d)).rejects.toThrow('database is locked');
    expect(w.store.has('providerModelMap')).toBe(false);
    expect(w.events).toEqual([]);
  });
  test('свой сервер не сохранился: выбор в ядро не уходит', async () => {
    const w = deps('api_save_custom_openai_config');
    await expect(saveSummarySetup(draft({ provider: 'custom-openai', custom: { ...EMPTY_CUSTOM, endpoint: 'http://s', model: 'm' } }), 'w', w.d)).rejects.toThrow();
    expect(w.calls.map((c) => c.cmd)).toEqual(['api_save_custom_openai_config']);
  });
  test('событие не ушло: в ядро записано, ошибки нет', async () => {
    const w = deps();
    w.d.emit = async () => {
      throw new Error('no window');
    };
    await expect(saveSummarySetup(draft(), 'w', w.d)).resolves.toMatchObject({ provider: 'builtin-ai' });
  });
  test('битая память модели: пусто, не падает', () => {
    expect(readModelMap({ getItem: () => '{oops' })).toEqual({});
    expect(readModelMap({ getItem: () => '[1]' })).toEqual({});
    expect(readModelMap(null)).toEqual({});
  });
});

describe('импорт и «Распознать заново» вышли из беты', () => {
  const run = (enabled: boolean) => {
    const s = { enabled, writes: 0, logs: 0 };
    const changed = graduateImport({ enabled: () => s.enabled, enable: () => ((s.enabled = true), s.writes++), log: () => void s.logs++ });
    return { changed, ...s };
  };
  test('флаг выключен: включается один раз, в журнал строка', () => expect(run(false)).toMatchObject({ changed: true, enabled: true, writes: 1, logs: 1 }));
  test('флаг включён или его нет (по умолчанию включён): не трогаем', () => expect(run(true)).toMatchObject({ changed: false, writes: 0, logs: 0 }));
});

test('встроенные модели: лучшая сверху, незнакомая в конце', () => {
  const core = ['gemma3:1b', 'new:9b', 'gemma3:4b', 'qwen3.5:2b', 'qwen3.5:4b'].map((name) => ({ name }));
  expect(bestFirst(core).map((m) => m.name)).toEqual(['qwen3.5:4b', 'gemma3:4b', 'qwen3.5:2b', 'gemma3:1b', 'new:9b']);
});
