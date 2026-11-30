// Реплики встречи, как их видит человек на странице встречи и в копии текста: без галлюцинаций
// на тишине, соседние куски склеены по паузам. Только для показа: в базе реплики как были.
// Отдельно от meeting.ts: без Tauri, чтобы тесты не зависели от подмены ядра в соседних.

import type { Segment } from './meeting';
import { isShownText } from './speech';

/**
 * Пауза, меньше которой соседние реплики показываются одной. Распознавание режет речь на куски
 * по паузам и по длине (живые куски до 8 с), и одна фраза приходила несколькими строками.
 */
export const MERGE_PAUSE_SECONDS = 1.5;

/**
 * Предел длины склеенной реплики: монолог без пауз иначе становится одной репликой на минуты, её
 * трудно читать и искать по времени. Следующий кусок, который вывел бы реплику за предел, начинает новую.
 */
export const MAX_MERGED_SECONDS = 35;

/**
 * Склейка для показа и копирования: подряд идущие реплики одного говорящего (или без подписи)
 * с паузой меньше `MERGE_PAUSE_SECONDS` становятся одной, с временем и id первой, но не длиннее
 * `MAX_MERGED_SECONDS`. В базе реплики остаются как были. Нет времени у одной из двух: не склеиваются
 * (при сомнении как раньше).
 */
export function mergeSegments(segments: Segment[], maxPause = MERGE_PAUSE_SECONDS, maxLength = MAX_MERGED_SECONDS): Segment[] {
  const out: Segment[] = [];
  for (const s of segments) {
    const prev = out[out.length - 1];
    const gap = prev && prev.end != null && s.start != null ? s.start - prev.end : null;
    const length = prev && prev.start != null ? (s.end ?? s.start ?? prev.start) - prev.start : 0;
    if (prev && gap != null && gap < maxPause && prev.speaker === s.speaker && length <= maxLength) {
      out[out.length - 1] = { ...prev, text: `${prev.text} ${s.text}`.trim(), end: s.end ?? prev.end };
    } else {
      out.push(s);
    }
  }
  return out;
}

/** Реплики встречи, как их видит человек: без галлюцинаций на тишине, склеенные по паузам. */
export function shownSegments(segments: Segment[]): Segment[] {
  return mergeSegments(segments.filter((x) => isShownText(x.text)));
}
