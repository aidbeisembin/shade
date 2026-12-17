// Только в разработке и веб-демо на Vercel (NEXT_PUBLIC_DEMO=1, ссылки превью в PR): карточки итогов в заданном состоянии без модели и ядра, для снимков:
// ?mock=full&id=…&summaryError=<класс> (summary-error.ts) и ?summaryModel=missing|downloading|failed.
// Сырые строки вымышленные, такие же по виду, как у ядра. В сборке приложения всегда null.
'use client';

import type { SummaryState } from './meeting';
import { isSummaryErrorClass, type SummaryErrorClass } from './summary-error';

const RAW: Partial<Record<SummaryErrorClass, string>> = {
  model_missing: "Model file not found: ~/…/Qwen3.5-4B-Q4_K_M.gguf. Please download the model 'qwen3.5:4b' first.",
  no_key: 'API key not found for openai',
  bad_key: 'LLM API request failed with status 401 Unauthorized: {"error":{"code":"invalid_api_key"}}',
  offline: 'Failed to send request to LLM: error sending request for url (https://api.openai.com/v1/chat/completions): dns error',
  empty_answer: 'Final summary returned no visible summary content after reasoning removal',
  engine_failed: 'Sidecar closed stdout (process may have crashed)',
  timeout: 'Request timed out after 900s',
};

export function summaryPreview(params: URLSearchParams | null): SummaryState | null {
  const allowed = process.env.NODE_ENV === 'development' || process.env.NEXT_PUBLIC_DEMO === '1';
  if (!allowed || !params) return null;
  const cls = params.get('summaryError');
  if (isSummaryErrorClass(cls)) return { kind: 'failed', error: { cls, message: '', raw: RAW[cls] ?? 'something new and strange' } };
  const model = params.get('summaryModel');
  if (model === 'missing' || model === 'downloading' || model === 'failed') {
    return {
      kind: 'model',
      wait: {
        model: 'qwen3.5:4b',
        sizeMb: 2614,
        download: model,
        progress: model === 'downloading' ? 45 : null,
        raw: model === 'failed' ? 'Download timeout - No data received for 30 seconds' : undefined,
      },
    };
  }
  return null;
}
