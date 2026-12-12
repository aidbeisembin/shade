// Карточки итогов, когда их нет: ошибка по классу (lib/summary-error.ts) с одним действием и
// ожидание встроенной модели (lib/summary-model.ts). Сырая строка ядра в «Подробностях»,
// её можно скопировать для отзыва.
'use client';

import { DownloadSimple, GearSix, Warning } from '@phosphor-icons/react';
import { Alert, AlertDescription, AlertTitle } from '@/shade/components/ui/alert';
import { Button } from '@/shade/components/ui/button';
import { Spinner } from '@/shade/components/ui/spinner';
import { ErrorDetails } from '@/shade/components/ErrorDetails';
import { ArrowClockwise } from '@/shade/components/icons';
import { summaryErrorAction, type SummaryErrorClass } from '@/shade/lib/summary-error';
import type { ModelWait, SummaryFailure } from '@/shade/lib/meeting';
import { formatNumber } from '@/shade/lib/format';
import { useLang } from '@/shade/lib/lang';
import { t, tf, type StringKey } from '@/shade/strings';

const TEXT: Record<SummaryErrorClass, { title: StringKey; hint?: StringKey }> = {
  model_missing: { title: 'summaryErrModelMissing', hint: 'summaryErrModelMissingHint' },
  no_model: { title: 'summaryErrNoModel', hint: 'summaryErrNoModelHint' },
  no_key: { title: 'summaryErrNoKey', hint: 'summaryErrNoKeyHint' },
  bad_key: { title: 'summaryErrBadKey', hint: 'summaryErrBadKeyHint' },
  offline: { title: 'summaryErrOffline', hint: 'summaryErrOfflineHint' },
  ollama_down: { title: 'summaryErrOllama', hint: 'summaryErrOllamaHint' },
  provider_error: { title: 'summaryErrProvider', hint: 'summaryErrProviderHint' },
  timeout: { title: 'summaryErrTimeout', hint: 'summaryErrTimeoutHint' },
  empty_answer: { title: 'summaryErrEmpty', hint: 'summaryErrEmptyHint' },
  engine_failed: { title: 'summaryErrEngine', hint: 'summaryErrEngineHint' },
  no_text: { title: 'summaryErrNoText', hint: 'errNoTranscriptText' },
  busy: { title: 'summaryErrBusy', hint: 'errDbLocked' },
  unknown: { title: 'summaryErrUnknown', hint: 'summaryErrUnknownHint' },
};

export const SUMMARY_SETTINGS = '/settings?tab=summary';

/** Тексты класса: заголовок и подсказка (для тестов и снимков). */
export function summaryErrorText(cls: SummaryErrorClass) {
  const { title, hint } = TEXT[cls];
  return { title: t(title), hint: hint ? t(hint) : '' };
}

/** error: красная карточка с треугольником; state: спокойное состояние (модель качается или ещё не скачана). */
function Card({ title, hint, children, tone = 'error', icon }: { title: string; hint: string; children?: React.ReactNode; tone?: 'error' | 'state'; icon?: React.ReactNode }) {
  return (
    <Alert variant={tone === 'error' ? 'destructive' : 'default'} className="rounded-tile bg-card p-5" role={tone === 'error' ? 'alert' : 'status'}>
      {icon ?? <Warning />}
      <div>
        <AlertTitle>{title}</AlertTitle>
        <AlertDescription>
          {hint && <p>{hint}</p>}
          {children && <div className="mt-4 flex flex-wrap items-start gap-3 [&>details[open]]:basis-full">{children}</div>}
        </AlertDescription>
      </div>
    </Alert>
  );
}

export function SummaryErrorCard({
  failure,
  onRetry,
  onSettings,
  onDownload,
}: {
  failure: SummaryFailure;
  /** Нет у короткой встречи и во время записи: тогда кнопки повтора нет. */
  onRetry?: () => void;
  onSettings: () => void;
  onDownload?: () => void;
}) {
  useLang();
  const { title, hint } = summaryErrorText(failure.cls);
  const action = summaryErrorAction(failure.cls);
  return (
    <Card title={title} hint={hint}>
      {action === 'retry' && onRetry && (
        <Button variant="outline" size="main" onClick={onRetry}>
          <ArrowClockwise />
          {t('retry')}
        </Button>
      )}
      {action === 'settings' && (
        <Button variant="outline" size="main" onClick={onSettings}>
          <GearSix />
          {t('summaryOpenSettings')}
        </Button>
      )}
      {action === 'download' && onDownload && (
        <Button variant="outline" size="main" onClick={onDownload}>
          <DownloadSimple />
          {t('summaryDownloadModelShort')}
        </Button>
      )}
      <ErrorDetails raw={failure.raw} copyable />
    </Card>
  );
}

/** Встроенная модель не скачана, качается или загрузка упала. */
export function ModelWaitCard({ wait, onDownload }: { wait: ModelWait; onDownload: () => void }) {
  useLang();
  const mb = formatNumber(wait.sizeMb);
  if (wait.download === 'downloading') {
    const pct = wait.progress === null ? '' : ` · ${tf('summaryModelLoadingPct', { pct: Math.round(wait.progress) })}`;
    return <Card tone="state" icon={<Spinner />} title={`${t('summaryModelLoading')}${pct}`} hint={t('summaryModelLoadingHint')} />;
  }
  const failed = wait.download === 'failed';
  return (
    <Card
      tone={failed ? 'error' : 'state'}
      icon={failed ? undefined : <DownloadSimple />}
      title={t(failed ? 'summaryDownloadFailed' : 'summaryErrModelMissing')}
      hint={t(failed ? 'summaryDownloadFailedHint' : 'summaryErrModelMissingHint')}
    >
      <Button size="main" onClick={onDownload}>
        <DownloadSimple />
        {tf('summaryDownloadModel', { mb })}
      </Button>
      {failed && wait.raw && <ErrorDetails raw={wait.raw} copyable />}
    </Card>
  );
}
