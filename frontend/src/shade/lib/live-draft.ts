// Черновик живого текста (событие ядра transcript-draft, src-tauri/src/audio/draft.rs): слова видны
// примерно через секунду, а точный текст основной модели приходит кусками позже и встаёт на их место.
//
// Черновик живёт только здесь, на экране записи. В TranscriptContext он не попадает, поэтому его нет
// в сохранённой встрече, итогах, названии, поиске, счётчиках и восстановлении после сбоя.
//
// Замена без скачка: строки черновика режутся по тем же кускам речи, с теми же метками времени, что у
// точного текста. Точный текст идёт через буфер TranscriptContext (10 мс) и может отстать от события
// «черновик убран». Поэтому убранные слова держатся, пока их место не занял точный текст, но не
// дольше HOLD_MS: у куска без речи текста не будет вовсе.

/** Сколько ждать точный текст на месте убранных слов. */
export const HOLD_MS = 300;

export interface DraftWord {
  text: string;
  start: number;
  end: number;
  /** Пишется слитно с прежним словом. */
  join: boolean;
  /** Начало куска речи: то же, что `audio_start_time` у точного текста. */
  piece: number;
}

export interface DraftUpdate {
  words: DraftWord[];
  /** До этого места основная модель закончила. */
  until: number;
}

export interface DraftState extends DraftUpdate {
  held: DraftWord[];
  heldTill: number;
}

/** Строка черновика: кусок речи, который ещё ждёт точный текст. */
export interface DraftLine {
  start: number;
  text: string;
}

export const EMPTY_DRAFT: DraftState = { words: [], until: 0, held: [], heldTill: 0 };

const middle = (w: DraftWord) => (w.start + w.end) / 2;

export function applyDraft(prev: DraftState, next: DraftUpdate, now: number): DraftState {
  // Черновик кончился или выключился; у следующей записи время снова с нуля
  if (next.words.length === 0 && next.until === 0) return EMPTY_DRAFT;
  if (next.until <= prev.until) return { ...prev, words: next.words, until: Math.max(prev.until, next.until) };
  const still = now < prev.heldTill ? prev.held : [];
  const held = [...still, ...prev.words.filter((w) => middle(w) < next.until)];
  return { ...next, held, heldTill: held.length > 0 ? now + HOLD_MS : 0 };
}

/** Видимый черновик. `exactUntil`: где кончается последний точный текст на экране. */
export function draftLines(state: DraftState, exactUntil: number, now: number): DraftLine[] {
  const words = [...(now < state.heldTill ? state.held : []), ...state.words].filter((w) => middle(w) >= exactUntil);
  const lines: DraftLine[] = [];
  let piece: number | null = null;
  for (const w of words) {
    if (piece !== w.piece) {
      lines.push({ start: w.piece, text: '' });
      piece = w.piece;
    }
    const line = lines[lines.length - 1];
    line.text += line.text && !w.join ? ` ${w.text}` : w.text;
  }
  return lines;
}
