// Подписка на черновик живого текста; правила замены в lib/live-draft.ts.
'use client';

import { useEffect, useMemo, useState } from 'react';
import { applyDraft, draftLines, EMPTY_DRAFT, type DraftLine, type DraftUpdate } from './live-draft';
import { useTauriEvent } from './tauri-events';

/** Строки черновика. `exactUntil`: конец последнего точного текста, секунды от начала записи. */
export function useLiveDraft(exactUntil: number): DraftLine[] {
  const [state, setState] = useState(EMPTY_DRAFT);
  const [, expire] = useState(0);
  useTauriEvent<DraftUpdate>('transcript-draft', (e) => {
    const { words, until } = e.payload ?? {};
    if (Array.isArray(words)) setState((prev) => applyDraft(prev, { words, until: until ?? 0 }, performance.now()));
  });
  // Точный текст так и не пришёл (кусок без речи): убранные слова уходят сами
  useEffect(() => {
    const left = state.heldTill - performance.now();
    if (left <= 0) return;
    const id = window.setTimeout(() => expire((n) => n + 1), left + 1);
    return () => window.clearTimeout(id);
  }, [state.heldTill]);
  const now = performance.now();
  const held = now < state.heldTill;
  // Лента перерисовывается, только когда строки в самом деле другие
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => draftLines(state, exactUntil, now), [state, exactUntil, held]);
}
