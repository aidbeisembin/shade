// Название движка для подписей («Теперь распознаёт GigaAM», «Выбрано вручную: Parakeet»).
// Имена собственные, одинаковы на любом языке (как LABELS в lib/privacy.ts), поэтому не в strings.ts.

import { modelIdOf } from '@/shade/lib/speech-choice';
import { GIGAAM_PROVIDER, isTinyasr, isWhisperTurbo, WHISPER_PROVIDER } from '@/shade/lib/speech-variant';

export function engineName(provider: string | null | undefined, model: string | null | undefined): string {
  // 'tinyasr': имя движка в событии ядра о замене, в настройках его нет
  if (provider === 'tinyasr' || isTinyasr(provider, model)) return MODEL_NAME.tinyasr;
  if (provider === GIGAAM_PROVIDER) return 'GigaAM';
  if (provider === 'parakeet') return 'Parakeet';
  if (provider === WHISPER_PROVIDER || provider === 'whisper') {
    if (!model) return 'Whisper';
    if (isWhisperTurbo(model)) return 'Whisper Turbo';
    const id = modelIdOf(WHISPER_PROVIDER, model);
    return id ? MODEL_NAME[id] : `Whisper ${model}`;
  }
  return provider || '?';
}

/** Имя карточки модели в «Модели распознавания» (lib/speech-choice.ts). */
export const MODEL_NAME = {
  gigaam: 'GigaAM',
  'whisper-turbo': 'Whisper Turbo',
  tinyasr: 'TinyASR',
  parakeet: 'Parakeet',
  'whisper-large': 'Whisper Large v3',
  'whisper-medium': 'Whisper Medium',
  'whisper-small': 'Whisper Small',
  'whisper-base': 'Whisper Base',
  'whisper-tiny': 'Whisper Tiny',
} as const;
