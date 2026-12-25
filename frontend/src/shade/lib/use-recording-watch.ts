// Подписки сторожа записи на события ядра и то, что из них следует: состояние для дока
// (recording-watch.ts), системные уведомления, когда человек в другом окне, карточка в стопке и
// пометка для страницы встречи после автоостановки. Один экземпляр: в доке (RecordDock).
'use client';

import { useCallback, useEffect, useReducer, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { subscribe } from './tauri-events';
import { corner } from './corner';
import { notifyIfAway } from './system-notify';
import {
  WATCH_IDLE,
  autoStopReasonText,
  parseReason,
  parseSource,
  reduceWatch,
  rememberAutoStop,
  type AutoStopReason,
} from './recording-watch';
import { t, tf } from '@/shade/strings';

interface AutoStopPayload {
  reason?: string;
  detail?: string | null;
  silence_minutes?: number;
}

/** Карточка в стопке после автоостановки: стоит, пока человек не закроет (он был не у окна). */
export function showAutoStopped(reason: AutoStopReason, minutes: number) {
  corner.show({
    id: 'recording-auto-stopped',
    timeout: null,
    view: { icon: reason === 'silence' ? 'info' : 'problem', title: t('autoStopTitle'), hint: autoStopReasonText(reason, minutes), role: reason === 'silence' ? 'status' : 'alert' },
  });
}

export function useRecordingWatch(isRecording: boolean) {
  const [state, dispatch] = useReducer(reduceWatch, WATCH_IDLE);
  /** Папка последней остановленной записи: ядро сообщает её событием recording-stopped. */
  const folder = useRef<string | null>(null);

  useEffect(() => {
    const offs = [
      subscribe('recording-started', () => {
        folder.current = null;
        corner.dismiss('recording-auto-stopped');
        dispatch({ type: 'started' });
      }),
      subscribe<{ folder_path?: string | null }>('recording-stopped', (e) => {
        folder.current = e.payload?.folder_path ?? null;
      }),
      subscribe<{ silence_minutes?: number; stop_in_minutes?: number }>('recording-idle-ask', (e) => {
        const silenceMinutes = Number(e.payload?.silence_minutes ?? 10);
        const stopInMinutes = Number(e.payload?.stop_in_minutes ?? 5);
        dispatch({ type: 'idle-ask', silenceMinutes, stopInMinutes });
        notifyIfAway(t('idleAskTitle'), tf('idleNotifyBody', { silence: silenceMinutes, stop: stopInMinutes }));
      }),
      subscribe('recording-idle-cleared', () => dispatch({ type: 'idle-cleared' })),
      subscribe<{ source?: string }>('recording-source-lost', (e) => {
        const source = parseSource(e.payload?.source);
        if (!source) return;
        dispatch({ type: 'source-lost', source });
        const mic = source === 'microphone';
        notifyIfAway(t(mic ? 'sourceLostMicTitle' : 'sourceLostSystemTitle'), t(mic ? 'micLostHint' : 'sourceLostSystemHint'), 'error');
      }),
      subscribe<{ source?: string }>('recording-source-back', (e) => {
        const source = parseSource(e.payload?.source);
        if (source) dispatch({ type: 'source-back', source });
      }),
      subscribe('recording-save-failing', () => {
        dispatch({ type: 'save-failing' });
        notifyIfAway(t('saveFailingTitle'), t('saveFailingHint'), 'error');
      }),
      subscribe<{ stage?: string }>('recording-shutdown-progress', (e) => dispatch({ type: 'shutdown', stage: String(e.payload?.stage ?? '') })),
      subscribe('recording-auto-stopping', () => dispatch({ type: 'shutdown', stage: 'stopping_audio' })),
      subscribe<AutoStopPayload>('recording-auto-stopped', (e) => {
        const reason = parseReason(e.payload?.reason);
        const minutes = Number(e.payload?.silence_minutes ?? 15);
        if (e.payload?.detail) console.info(`[shade] Запись остановлена ядром: ${reason} (${e.payload.detail})`);
        rememberAutoStop(folder.current, { reason, minutes, at: Date.now() });
        showAutoStopped(reason, minutes);
        notifyIfAway(t('autoStopTitle'), autoStopReasonText(reason, minutes), reason === 'silence' ? 'stopped' : 'error');
      }),
      // Неустранимая ошибка потока: ядро следом останавливает запись само (recording-auto-stopped)
      subscribe<string>('recording-error', (e) => console.warn('[shade] Ошибка записи в ядре:', e.payload)),
    ];
    return () => offs.forEach((off) => off());
  }, []);

  // Запись кончилась (в том числе остановкой ядра): стадии дальше ведёт оригинальный хук
  useEffect(() => {
    if (!isRecording) dispatch({ type: 'stopped' });
  }, [isRecording]);

  /** «Продолжить»: счёт тишины с нуля, следующий вопрос через те же 10 минут. */
  const keepGoing = useCallback(() => {
    dispatch({ type: 'idle-cleared' });
    void invoke('recording_keep_going').catch((error) => console.info('[shade] «Продолжить» не дошло до ядра:', error));
  }, []);
  const settle = useCallback(() => dispatch({ type: 'settled' }), []);

  return { state, keepGoing, settle };
}
