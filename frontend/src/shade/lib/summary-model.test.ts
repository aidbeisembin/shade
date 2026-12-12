import { describe, expect, test } from 'bun:test';
import { createModelQueue, summaryReadiness, type DownloadEvent, type SummaryModelDeps } from './summary-model';

type Answer = unknown | ((args?: Record<string, unknown>) => unknown);

function deps(answers: Record<string, Answer>, opts: { downloadError?: string; retry?: boolean; eventOnError?: boolean } = {}) {
  let emit: (e: DownloadEvent) => void = () => {};
  const calls: string[] = [];
  const retries: Array<{ run: () => void; attempt: number }> = [];
  const d: SummaryModelDeps = {
    async invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
      calls.push(cmd);
      if (cmd === 'builtin_ai_download_model' && opts.downloadError) {
        // ядро сначала шлёт событие error, потом команда отвечает отказом
        if (opts.eventOnError) emit({ model: args?.modelName as string, status: 'error', error: opts.downloadError });
        throw new Error(opts.downloadError);
      }
      const a = answers[cmd];
      if (a instanceof Error) throw a;
      return (typeof a === 'function' ? (a as (x?: Record<string, unknown>) => unknown)(args) : a) as T;
    },
    async listen(_event, fn) {
      emit = fn;
      return () => {};
    },
    ...(opts.retry ? { retryLater: (run: () => void, attempt: number) => void retries.push({ run, attempt }) } : {}),
  };
  return { d, calls, retries, emit: (e: DownloadEvent) => emit(e) };
}

const REC = { builtin_ai_get_recommended_model: 'qwen3.5:4b' };
const AVAILABLE = { status: { type: 'available' }, size_mb: 2614 };
const MISSING = { status: { type: 'not_downloaded' }, size_mb: 2614 };

describe('чем делать итоги: человек модель не выбирает', () => {
  test('модель не выбрана: встроенная, рекомендованная ядром', async () => {
    const { d } = deps({ ...REC, api_get_model_config: null, builtin_ai_get_model_info: MISSING });
    expect(await summaryReadiness(d)).toEqual({ kind: 'missing', model: 'qwen3.5:4b', sizeMb: 2614, local: 'no-model' });
  });

  test('настройки не читаются (ядро ответило ошибкой): тоже встроенная', async () => {
    const { d } = deps({ ...REC, api_get_model_config: new Error('no rows returned'), builtin_ai_get_model_info: AVAILABLE });
    expect(await summaryReadiness(d)).toEqual({ kind: 'ready', provider: 'builtin-ai', model: 'qwen3.5:4b', local: 'no-model' });
  });

  test('рекомендация недоступна: запасная 4B', async () => {
    const { d } = deps({ builtin_ai_get_recommended_model: new Error('x'), api_get_model_config: null, builtin_ai_get_model_info: AVAILABLE });
    expect((await summaryReadiness(d)).kind === 'ready' && (await summaryReadiness(d))).toMatchObject({ model: 'qwen3.5:4b' });
  });

  test('облако с ключом: как в настройках, встроенная не проверяется', async () => {
    const { d, calls } = deps({ api_get_model_config: { provider: 'openai', model: 'gpt-4o-mini' }, api_get_api_key: 'sk-test' });
    expect(await summaryReadiness(d)).toEqual({ kind: 'ready', provider: 'openai', model: 'gpt-4o-mini' });
    expect(calls).not.toContain('builtin_ai_get_model_info');
  });

  test('облако без ключа: встроенная, без похода в настройки', async () => {
    const { d } = deps({ ...REC, api_get_model_config: { provider: 'claude', model: 'claude-x' }, api_get_api_key: '', builtin_ai_get_model_info: AVAILABLE });
    expect(await summaryReadiness(d)).toEqual({ kind: 'ready', provider: 'builtin-ai', model: 'qwen3.5:4b', local: 'no-key' });
  });

  test('Ollama и свой адрес ключ не проверяют', async () => {
    const { d, calls } = deps({ api_get_model_config: { provider: 'ollama', model: 'llama3' } });
    expect(await summaryReadiness(d)).toEqual({ kind: 'ready', provider: 'ollama', model: 'llama3' });
    expect(calls).not.toContain('api_get_api_key');
  });

  test('облако только что не ответило (local): встроенная с пометкой', async () => {
    const { d } = deps({ ...REC, api_get_model_config: { provider: 'openai', model: 'gpt-4o-mini' }, builtin_ai_get_model_info: AVAILABLE });
    expect(await summaryReadiness(d, { local: true })).toEqual({ kind: 'ready', provider: 'builtin-ai', model: 'qwen3.5:4b', local: 'cloud-failed' });
  });

  test('встроенная из настроек остаётся своей при local', async () => {
    const { d } = deps({ ...REC, api_get_model_config: { provider: 'builtin-ai', model: 'qwen3.5:2b' }, builtin_ai_get_model_info: AVAILABLE });
    expect(await summaryReadiness(d, { local: true })).toEqual({ kind: 'ready', provider: 'builtin-ai', model: 'qwen3.5:2b' });
  });

  test('встроенная скачана', async () => {
    const { d } = deps({ api_get_model_config: { provider: 'builtin-ai', model: 'qwen3.5:4b' }, builtin_ai_get_model_info: AVAILABLE });
    expect(await summaryReadiness(d)).toEqual({ kind: 'ready', provider: 'builtin-ai', model: 'qwen3.5:4b' });
  });

  test('встроенная не скачана: размер для подсказки', async () => {
    const { d } = deps({ api_get_model_config: { provider: 'builtin-ai', model: 'qwen3.5:4b' }, builtin_ai_get_model_info: MISSING });
    expect(await summaryReadiness(d)).toEqual({ kind: 'missing', model: 'qwen3.5:4b', sizeMb: 2614 });
  });

  test('недокачанный файл после перезапуска (corrupted): тоже качать', async () => {
    const { d } = deps({
      api_get_model_config: { provider: 'builtin-ai', model: 'qwen3.5:4b' },
      builtin_ai_get_model_info: { status: { type: 'corrupted', file_size: 10, expected_min_size: 99 }, size_mb: 2614 },
    });
    expect((await summaryReadiness(d)).kind).toBe('missing');
  });

  test('качается: прогресс', async () => {
    const { d } = deps({
      api_get_model_config: { provider: 'builtin-ai', model: 'qwen3.5:4b' },
      builtin_ai_get_model_info: { status: { type: 'downloading', progress: 45 }, size_mb: 2614 },
    });
    expect(await summaryReadiness(d)).toEqual({ kind: 'downloading', model: 'qwen3.5:4b', sizeMb: 2614, progress: 45 });
  });

  test('модели нет в списке ядра: рекомендованная вместо неё', async () => {
    const { d } = deps({
      ...REC,
      api_get_model_config: { provider: 'builtin-ai', model: 'old:1b' },
      builtin_ai_get_model_info: (args?: Record<string, unknown>) => (args?.modelName === 'old:1b' ? null : AVAILABLE),
    });
    expect(await summaryReadiness(d)).toEqual({ kind: 'ready', provider: 'builtin-ai', model: 'qwen3.5:4b', local: 'no-model' });
  });
});

describe('итоги сами после загрузки модели', () => {
  test('встреча из очереди запускается один раз по completed', async () => {
    const { d, emit } = deps({});
    const q = createModelQueue(d);
    let runs = 0;
    await q.wait('m1', 'qwen3.5:4b', () => runs++);
    emit({ model: 'qwen3.5:4b', status: 'downloading', progress: 40 });
    expect(q.state()).toEqual({ kind: 'downloading', progress: 40 });
    expect(runs).toBe(0);
    emit({ model: 'qwen3.5:4b', status: 'completed', progress: 100 });
    emit({ model: 'qwen3.5:4b', status: 'completed', progress: 100 });
    expect(runs).toBe(1);
    expect(q.isWaiting('m1')).toBe(false);
  });

  test('чужая модель не запускает итоги', async () => {
    const { d, emit } = deps({});
    const q = createModelQueue(d);
    let runs = 0;
    await q.wait('m1', 'qwen3.5:4b', () => runs++);
    emit({ model: 'gemma3:1b', status: 'completed' });
    expect(runs).toBe(0);
  });

  test('загрузка оборвалась: Shade сам повторяет, человек видит загрузку, не ошибку', async () => {
    const { d, emit, retries, calls } = deps({}, { retry: true });
    const q = createModelQueue(d);
    await q.wait('m1', 'qwen3.5:4b', () => {});
    await q.download('qwen3.5:4b');
    emit({ model: 'qwen3.5:4b', status: 'error', error: 'Download timeout - No data received for 30 seconds' });
    expect(q.state().kind).toBe('downloading');
    expect(retries.map((r) => r.attempt)).toEqual([1]);
    retries[0].run();
    await Promise.resolve();
    expect(calls.filter((c) => c === 'builtin_ai_download_model').length).toBe(2);
  });

  test('событие error и отказ команды об одной неудаче: один повтор', async () => {
    const { d, retries } = deps({}, { retry: true, downloadError: 'Download timeout', eventOnError: true });
    const q = createModelQueue(d);
    await q.wait('m1', 'qwen3.5:4b', () => {});
    await q.download('qwen3.5:4b');
    expect(retries.length).toBe(1);
  });

  test('три неудачи подряд: карточка «не скачалась», встреча ждёт; «Повторить» считает заново', async () => {
    const { d, retries } = deps({}, { retry: true, downloadError: 'Download failed with status: 503' });
    const q = createModelQueue(d);
    await q.wait('m1', 'qwen3.5:4b', () => {});
    await q.download('qwen3.5:4b');
    for (let i = 0; i < 3; i++) {
      retries[i].run();
      await new Promise((r) => setTimeout(r, 0));
    }
    expect(retries.length).toBe(3);
    expect(q.state()).toEqual({ kind: 'failed', error: 'Download failed with status: 503' });
    expect(q.isWaiting('m1')).toBe(true);
    await q.download('qwen3.5:4b', { manual: true });
    expect(retries.length).toBe(4);
    expect(q.state().kind).toBe('downloading');
  });

  test('никто не ждёт: без повторов', async () => {
    const { d, emit, retries } = deps({}, { retry: true });
    const q = createModelQueue(d);
    await q.download('qwen3.5:4b');
    emit({ model: 'qwen3.5:4b', status: 'error', error: 'x' });
    expect(retries.length).toBe(0);
    expect(q.state().kind).toBe('failed');
  });

  test('«уже качается» (начато при первом запуске) не ошибка', async () => {
    const { d } = deps({}, { downloadError: 'Download already in progress' });
    const q = createModelQueue(d);
    await q.download('qwen3.5:4b');
    expect(q.state().kind).toBe('downloading');
  });

  test('без повторов (вне окна): отказ команды загрузки даёт failed с текстом ядра', async () => {
    const { d } = deps({}, { downloadError: 'Download failed with status: 404 Not Found' });
    const q = createModelQueue(d);
    await q.download('qwen3.5:4b');
    expect(q.state()).toEqual({ kind: 'failed', error: 'Download failed with status: 404 Not Found' });
  });
});
