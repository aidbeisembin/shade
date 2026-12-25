// Загрузка моделей в стопке. Оригинал (components/shared/DownloadProgressToast.tsx) показывает её
// через toast.custom своей английской карточкой с серой полосой. Файл оригинала не меняем: здесь
// данные загрузки берутся из переданного им элемента (props.download) и показываются обычной
// карточкой стопки на языке интерфейса. Не узнали элемент: он показывается как есть (toasts.tsx).

import { isValidElement, type ReactNode } from 'react';
import type { CornerView } from './corner';
import { t, tf, type StringKey } from '@/shade/strings';

export interface ModelDownload {
  /** «Transcription Model (Parakeet)» или «Summary Model (gemma…)»: по началу различаем, что качается. */
  displayName: string;
  downloadedMb: number;
  totalMb: number;
  status: 'downloading' | 'completed' | 'error' | 'cancelled';
  error?: string;
}

const STATUSES = ['downloading', 'completed', 'error', 'cancelled'];

function isDownload(v: unknown): v is ModelDownload {
  if (typeof v !== 'object' || v === null) return false;
  const d = v as Partial<ModelDownload>;
  return typeof d.displayName === 'string' && STATUSES.includes(d.status as string);
}

/** Загрузка из элемента карточки оригинала; null: это не она. */
export function downloadOf(node: ReactNode): { download: ModelDownload; onDismiss?: () => void } | null {
  if (!isValidElement(node)) return null;
  const { download, onDismiss } = node.props as { download?: unknown; onDismiss?: unknown };
  if (!isDownload(download)) return null;
  return { download, onDismiss: typeof onDismiss === 'function' ? (onDismiss as () => void) : undefined };
}

/** Что сделать после ошибки: начало строки ставит оригинал (categorizeError). */
function errorHint(error: string | undefined): StringKey {
  if (/^Network error/.test(error ?? '')) return 'dlCheckInternet';
  if (/^Storage error/.test(error ?? '')) return 'dlCheckDisk';
  return 'dlRetryInSettings';
}

export function downloadView(d: ModelDownload): CornerView {
  const summary = d.displayName.startsWith('Summary Model');
  switch (d.status) {
    case 'completed':
      return { icon: 'done', title: t(summary ? 'dlSummaryDone' : 'dlSpeechDone') };
    case 'cancelled':
      return { icon: 'info', title: t('dlCancelled') };
    case 'error':
      return {
        icon: 'problem',
        tone: 'error',
        role: 'alert',
        title: t(summary ? 'dlSummaryFailed' : 'dlSpeechFailed'),
        hint: t(errorHint(d.error)),
        hintTitle: d.error,
      };
    default: {
      const title = t(summary ? 'dlSummary' : 'dlSpeech');
      const total = Math.round(d.totalMb);
      // Размер неизвестен: ни «0 из 0», ни полосы, только крутилка
      if (!(total > 0)) return { icon: 'progress', title };
      const done = Math.min(total, Math.max(0, Math.round(d.downloadedMb) || 0));
      return { icon: 'progress', title, hint: tf('obOfMb', { done, total }), percent: Math.round((done / total) * 100) };
    }
  }
}
