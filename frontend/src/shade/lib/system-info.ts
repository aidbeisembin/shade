// Версия macOS для отзыва и статистики. WebKit в окне приложения замораживает её в строке
// браузера на 10_15_7, поэтому раньше в отзывах было «macOS unknown» (feedback/send.ts,
// macosFromUserAgent). Настоящую версию знает ядро: команда shade_system_info (shade_diag.rs).
// Ядро не ответило (заглушки, старое ядро): версия по строке браузера, то есть чаще «unknown».
'use client';

import { macosFromUserAgent } from './feedback/send';

type Invoke = <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;

let known: string | null = null;
let pending: Promise<string | null> | null = null;

async function tauriInvoke<T>(cmd: string): Promise<T> {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<T>(cmd);
}

/** Только цифры и точки: в отзыв и статистику не уйдёт ничего, кроме номера версии. */
export function cleanVersion(v: unknown): string | null {
  const s = String(v ?? '').trim();
  return /^\d{1,3}(?:\.\d{1,3}){0,2}$/.test(s) ? s : null;
}

/** Версия macOS от ядра; один запрос за запуск. null, если ядро не ответило. */
export async function macosVersion(invoke: Invoke = tauriInvoke): Promise<string | null> {
  if (known) return known;
  if (!pending) {
    pending = invoke<{ macos?: string } | null>('shade_system_info')
      .then((info) => {
        known = cleanVersion(info?.macos);
        return known;
      })
      .catch(() => null)
      .finally(() => {
        pending = null;
      });
  }
  return pending;
}

/** Для отзыва: от ядра, иначе по строке браузера («unknown», если и там нет). */
export async function macosForReport(invoke: Invoke = tauriInvoke): Promise<string> {
  const fromCore = await macosVersion(invoke);
  if (fromCore) return fromCore;
  return typeof navigator === 'undefined' ? 'unknown' : macosFromUserAgent(navigator.userAgent);
}

/** Для тестов. */
export function resetSystemInfo() {
  known = null;
  pending = null;
}
