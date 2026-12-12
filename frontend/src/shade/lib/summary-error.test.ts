import { describe, expect, test } from 'bun:test';
import { classifySummaryError, fallsBackToLocal, summaryErrorAction, SUMMARY_ERROR_CLASSES, isSummaryErrorClass } from './summary-error';

// Сырые строки взяты из прогона ядра (summary/repro_tests.rs) и из кода ядра; пути вымышленные.
const CASES: Array<[string, string, string | null]> = [
  ['model_missing', "Model file not found: /Users/x/Library/Application Support/com.aidbeisembin.shade/models/summary/Qwen3.5-4B-Q4_K_M.gguf. Please download the model 'qwen3.5:4b' first.", 'builtin-ai'],
  ['model_missing', "Model file is incomplete (still downloading): Qwen3.5-4B-Q4_K_M.gguf, 812 of 2614 MB", 'builtin-ai'],
  ['engine_failed', 'Generation failed: Failed to load model: unable to load model at "/Users/x/models/summary/Qwen3.5-4B-Q4_K_M.gguf"', 'builtin-ai'],
  ['engine_failed', 'Sidecar closed stdout (process may have crashed)', 'builtin-ai'],
  ['engine_failed', 'Generation failed: llama_decode() failed', 'builtin-ai'],
  ['timeout', 'Request timed out after 900s', 'builtin-ai'],
  ['empty_answer', 'Final summary returned no visible summary content after reasoning removal', 'builtin-ai'],
  ['empty_answer', 'Final summary contains no visible content after title removal', 'builtin-ai'],
  ['empty_answer', 'Translation to Russian failed: Translation contained an unterminated reasoning marker', 'builtin-ai'],
  ['no_model', 'model not configured', null],
  ['no_model', 'Unknown model: qwen9:1b', 'builtin-ai'],
  ['no_key', 'API key not found for openai', 'openai'],
  ['bad_key', 'LLM API request failed with status 401 Unauthorized: {\n  "error": {\n    "message": "Incorrect API key provided: sk-shade-***", "code": "invalid_api_key"\n  }\n}', 'openai'],
  ['bad_key', 'LLM API request failed with status 403 Forbidden: {"error":{"type":"permission_error"}}', 'claude'],
  ['provider_error', 'LLM API request failed with status 429 Too Many Requests: {"error":{"message":"Rate limit reached"}}', 'openai'],
  ['provider_error', 'LLM API request failed with status 529 <unknown status code>: {"type":"error","error":{"type":"overloaded_error"}}', 'claude'],
  ['offline', 'Failed to send request to LLM: error sending request for url (https://api.openai.com/v1/chat/completions): error trying to connect: dns error: failed to lookup address information', 'openai'],
  ['offline', 'Failed to send request to LLM: error sending request for url (http://127.0.0.1:9/v1/chat/completions): error trying to connect: tcp connect error: Connection refused (os error 61)', 'custom-openai'],
  ['ollama_down', 'Failed to send request to LLM: error sending request for url (http://localhost:11434/v1/chat/completions): error trying to connect: tcp connect error: Connection refused (os error 61)', 'ollama'],
  ['no_text', 'No transcript text', 'builtin-ai'],
  ['no_text', 'SHADE_NO_TEXT', 'builtin-ai'],
  ['busy', 'error returned from database: database is locked', 'builtin-ai'],
  ['unknown', 'something new and strange', 'builtin-ai'],
  ['unknown', '', 'builtin-ai'],
];

describe('класс ошибки итогов по сырой строке ядра', () => {
  for (const [cls, raw, provider] of CASES) {
    test(`${cls}: ${raw.slice(0, 70) || '(пусто)'}`, () => {
      expect(classifySummaryError(raw, { provider })).toBe(cls as never);
    });
  }

  test('одно действие: «Повторить», в настройки человек не идёт', () => {
    for (const c of SUMMARY_ERROR_CLASSES) expect(summaryErrorAction(c)).toBe(c === 'no_text' ? 'none' : 'retry');
  });

  test('после отказа облака итоги делает встроенная модель, после отказа встроенной нет', () => {
    for (const c of ['no_model', 'no_key', 'bad_key', 'offline', 'ollama_down', 'provider_error'] as const) expect(fallsBackToLocal(c)).toBe(true);
    for (const c of ['timeout', 'empty_answer', 'engine_failed', 'model_missing', 'no_text', 'busy', 'unknown'] as const) expect(fallsBackToLocal(c)).toBe(false);
  });

  test('класс проверяется перед отправкой наружу', () => {
    expect(isSummaryErrorClass('offline')).toBe(true);
    expect(isSummaryErrorClass('Model file not found: /Users/x')).toBe(false);
  });
});
