// Шаг 3 «Почти готово»: язык встреч (вариант определяет модель) и прогресс модели
// распознавания; «Открыть Shade» активна, как только она скачана. Модель для итогов докачивается в фоне (тост DownloadProgressToastProvider
// появится уже в приложении). Ошибка загрузки: понятный текст и «Повторить».
'use client';

import { Sparkle } from '@phosphor-icons/react';
import { Button } from '@/shade/components/ui/button';
import { Spinner } from '@/shade/components/ui/spinner';
import { cn } from '@/shade/lib/utils';
import { t, tf } from '@/shade/strings';
import { formatNumber } from '@/shade/lib/format';
import { HINT_CLASS, TITLE_CLASS, mainButtonClass } from './ui';
import { useLang } from '@/shade/lib/lang';
import { UserSound } from '@/shade/components/icons';
import { SELECT, VARIANT_ABOUT, VARIANT_LABEL } from '@/shade/components/SpeechVariantSelect';
import { modelOf, SPEECH_VARIANTS, type SpeechVariant } from '@/shade/lib/speech-variant';

export interface SpeechModelState {
  ready: boolean;
  percent: number;
  downloadedMb: number;
  totalMb: number;
  failed: boolean;
  retrying: boolean;
}

const mb = (value: number) => formatNumber(Math.round(value));

export function ReadyStep({
  speech,
  variant,
  onVariant,
  summaryReady,
  busy,
  onRetry,
  onOpen,
}: {
  speech: SpeechModelState;
  variant: SpeechVariant;
  onVariant: (variant: SpeechVariant) => void;
  summaryReady: boolean;
  busy: boolean;
  onRetry: () => void;
  onOpen: () => void;
}) {
  useLang();
  const percent = Math.max(0, Math.min(100, Math.round(speech.percent)));
  const caption = speech.failed
    ? t('obDownloadFailed')
    : speech.ready
      ? t('obModelReady')
      : speech.totalMb > 0
        ? t('obOfMb').replace('{done}', mb(speech.downloadedMb)).replace('{total}', mb(speech.totalMb))
        : t('obPreparing');

  return (
    <div className="flex flex-col">
      <h1 className={TITLE_CLASS}>{t('obReadyTitle')}</h1>
      <p className={`mt-2 ${HINT_CLASS}`}>{t('obReadyHint')}</p>

      <label className="mt-6 block">
        <span className="mb-2 block pl-4 text-[15px] font-semibold leading-6">{t('speechLangTitle')}</span>
        <select className={SELECT} value={variant} disabled={busy} onChange={(e) => onVariant(e.target.value as SpeechVariant)}>
          {SPEECH_VARIANTS.map((v) => (
            <option key={v} value={v}>
              {t(VARIANT_LABEL[v])}
            </option>
          ))}
        </select>
        <span className="mt-2 block pl-4 text-pretty text-[13px] leading-5 text-muted-foreground">
          {tf(VARIANT_ABOUT[variant], { mb: modelOf(variant).mb })}
        </span>
      </label>

      <div className="mt-4 rounded-nested bg-muted py-4 pl-4 pr-3">
        <div className="flex items-center gap-3">
          <UserSound className="size-5 shrink-0 text-foreground" aria-hidden />
          <div className="min-w-0 flex-1">
            <p className="text-[15px] font-semibold leading-6">{t('obSpeechModel')}</p>
            <p role="status" className={cn('text-pretty text-[13px] leading-5', speech.failed ? 'text-giants-ink' : 'text-muted-foreground')}>
              {caption}
            </p>
          </div>
          {speech.failed ? (
            <Button variant="outline" className="shrink-0 bg-card hover:bg-background" disabled={speech.retrying} onClick={onRetry}>
              {speech.retrying && <Spinner size={20} tone="inherit" />}
              {t('retry')}
            </Button>
          ) : speech.ready ? null : percent === 0 ? (
            <Spinner size={20} className="shrink-0" />
          ) : (
            <span className="shrink-0 text-[15px] font-semibold tabular-nums">{percent}%</span>
          )}
        </div>
        {/* Полоса прогресса: scaleX, без анимации ширины */}
        <div
          role="progressbar"
          aria-label={t('obSpeechModel')}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
          className="mr-1 mt-3 h-2 overflow-hidden rounded-full bg-foreground/10"
        >
          <div
            className={cn('shade-ob-bar h-full w-full rounded-full', speech.failed ? 'bg-giants' : 'bg-[hsl(var(--primary-edge))]')}
            style={{ transform: `scaleX(${percent / 100})` }}
          />
        </div>
      </div>

      <p className="mt-3 flex items-center gap-2 pl-4 text-[13px] leading-5 text-muted-foreground">
        <Sparkle className="size-4 shrink-0 text-indigo-ink" aria-hidden />
        {summaryReady ? t('obSummaryReady') : t('obSummaryLater')}
      </p>

      <Button size="main" className={mainButtonClass(busy, 'mt-6')} aria-busy={busy} disabled={!speech.ready || busy} onClick={onOpen}>
        {busy && <Spinner size={20} tone="inherit" />}
        {busy ? t('obOpening') : t('obOpenApp')}
      </Button>
    </div>
  );
}
