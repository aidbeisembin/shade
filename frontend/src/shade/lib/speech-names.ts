// Название движка для подписей («Теперь распознаёт GigaAM», «Выбрано вручную: Parakeet»).
// Имена собственные, одинаковы на любом языке (как LABELS в lib/privacy.ts), поэтому не в strings.ts.

import { GIGAAM_PROVIDER, WHISPER_PROVIDER, WHISPER_TURBO } from '@/shade/lib/speech-variant';

export function engineName(provider: string | null | undefined, model: string | null | undefined): string {
  if (provider === GIGAAM_PROVIDER) return 'GigaAM';
  if (provider === 'parakeet') return 'Parakeet';
  if (provider === WHISPER_PROVIDER || provider === 'whisper') {
    if (!model) return 'Whisper';
    return model === WHISPER_TURBO ? 'Whisper Turbo' : `Whisper ${model}`;
  }
  return provider || '?';
}
