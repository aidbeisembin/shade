import { describe, expect, test } from 'bun:test';
import { createModelQueue, summaryReadiness, type DownloadEvent, type SummaryModelDeps } from './summary-model';

function deps(answers: Record<string, unknown>, opts: { downloadError?: string } = {}) {
  let emit: (e: DownloadEvent) => void = () => {};
  const calls: string[] = [];
  const d: SummaryModelDeps = {
    async invoke<T>(cmd: string): Promise<T> {
      calls.push(cmd);
      if (cmd === 'builtin_ai_download_model' && opts.downloadError) throw new Error(opts.downloadError);
      return answers[cmd] as T;
    },
    async listen(_event, fn) {
      emit = fn;
      return () => {};
    },
  };
  return { d, calls, emit: (e: DownloadEvent) => emit(e) };
}

describe('готова ли модель итогов', () => {
  test('модель не выбрана', async () => {
    const { d } = deps({ api_get_model_config: null });
    expect(await summaryReadiness(d)).toEqual({ kind: 'no-model' });
  });

  test('облако: готово без проверок (отказ разберёт ядро)', async () => {
    const { d, calls } = deps({ api_get_model_config: { provider: 'openai', model: 'gpt-4o-mini' } });
    expect(await summaryReadiness(d)).toEqual({ kind: 'ready', provider: 'openai', model: 'gpt-4o-mini' });
    expect(calls).not.toContain('builtin_ai_get_model_info');
  });

  test('встроенная скачана', async () => {
    const { d } = deps({
      api_get_model_config: { provider: 'builtin-ai', model: 'qwen3.5:4b' },
      builtin_ai_get_model_info: { status: { type: 'available' }, size_mb: 2614 },
    });
    expect((await summaryReadiness(d)).kind).toBe('ready');
  });

  test('встроенная не скачана: размер для кнопки', async () => {
    const { d } = deps({
      api_get_model_config: { provider: 'builtin-ai', model: 'qwen3.5:4b' },
      builtin_ai_get_model_info: { status: { type: 'not_downloaded' }, size_mb: 2614 },
    });
    expect(await summaryReadiness(d)).toEqual({ kind: 'missing', model: 'qwen3.5:4b', sizeMb: 2614 });
  });

  test('недокачанный файл после перезапуска (corrupted): тоже «скачать»', async () => {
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

  test('модели нет в списке ядра: выбрать другую', async () => {
    const { d } = deps({ api_get_model_config: { provider: 'builtin-ai', model: 'old:1b' }, builtin_ai_get_model_info: null });
    expect(await summaryReadiness(d)).toEqual({ kind: 'no-model' });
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

  test('загрузка упала: состояние failed, встреча ждёт следующей попытки', async () => {
    const { d, emit } = deps({});
    const q = createModelQueue(d);
    await q.wait('m1', 'qwen3.5:4b', () => {});
    emit({ model: 'qwen3.5:4b', status: 'error', error: 'Download timeout - No data received for 30 seconds' });
    expect(q.state().kind).toBe('failed');
    expect(q.isWaiting('m1')).toBe(true);
  });

  test('«уже качается» (начато при первом запуске) не ошибка', async () => {
    const { d } = deps({}, { downloadError: 'Download already in progress' });
    const q = createModelQueue(d);
    await q.download('qwen3.5:4b');
    expect(q.state().kind).toBe('downloading');
  });

  test('отказ команды загрузки: failed с текстом ядра', async () => {
    const { d } = deps({}, { downloadError: 'Download failed with status: 404 Not Found' });
    const q = createModelQueue(d);
    await q.download('qwen3.5:4b');
    expect(q.state()).toEqual({ kind: 'failed', error: 'Download failed with status: 404 Not Found' });
  });
});
