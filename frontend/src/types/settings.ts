// Настройки распознавания и звука, общие для контекста, сервисов и экранов.
// Форматы хранения не меняются: те же поля приходят из ядра и лежат в localStorage.

/** Модель распознавания: ответ `api_get_transcript_config` и состояние ConfigContext. */
export interface TranscriptModelProps {
  provider: 'localWhisper' | 'parakeet' | 'deepgram' | 'elevenLabs' | 'groq' | 'openai';
  model: string;
  apiKey?: string | null;
}

/** Выбранные устройства записи; `null`: как в системе. */
export interface SelectedDevices {
  micDevice: string | null;
  systemDevice: string | null;
}
