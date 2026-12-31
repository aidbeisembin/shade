'use client';

// «Распознать заново» на странице встречи (меню «Ещё» и кнопка на плитке «Речь не распознана»).
//
// Что делает: ядро берёт сохранённый звук встречи и распознаёт его движком по языку встречи
// (один выбор, правило «Авто» как в настройках, lib/speech-choice.ts): Русский: GigaAM; Русский и
// английский: Whisper Turbo ru-en; English: Whisper Turbo en. Окно открывается с вариантом из
// настроек (ручная Whisper Turbo с русским показана «Русским», другой язык - без выбранного
// пункта и распознаётся как в настройках). Частые слова
// применяются к тексту любого движка. Команда start_retranscription_command заменяет текст
// одной транзакцией, только когда новый готов целиком (audio/retranscription.rs). Пока идёт
// работа, прежний текст на месте. Остановили, закрыли окно или приложение, ошибка, пустой
// результат: прежний текст остаётся. Итоги не пересчитываются сами: после успеха окно
// предлагает «Обновить итоги», решает человек. Вариант в окне не меняет настройки.
// Нет модели варианта: окно называет её и предлагает скачать, размер на кнопке (lib/speech-model.ts),
// распознавание начинается после загрузки.

import { isAutoRerecognizing } from '@/shade/lib/english-heard';
import { useEffect, useReducer, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { DownloadSimple, Warning } from '@phosphor-icons/react';
import { Button } from '@/shade/components/ui/button';
import { Spinner } from '@/shade/components/ui/spinner';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogTitle } from '@/shade/components/ui/dialog';
import { ArrowClockwise } from '@/shade/components/icons';
import { LangOptions } from '@/shade/components/SpeechChoice';
import { autoVariant, codeOfKind, langKind } from '@/shade/lib/speech-choice';
import { useConfig } from '@/contexts/ConfigContext';
import { getLang, useLang } from '@/shade/lib/lang';
import { checkSpeechModel, ensureSpeechModel, useSpeechModel } from '@/shade/lib/speech-model';
import { modelSize } from '@/shade/lib/model-size';
import { engineName } from '@/shade/lib/speech-names';
import { classifyFailure, initialVariant, isBusy, nextPhase, rerecSpec, rerecTarget, type RerecPhase } from '@/shade/lib/rerecognize';
import { parseWords, readWords } from '@/shade/lib/speech-settings';
import { targetOf, type SpeechVariant } from '@/shade/lib/speech-variant';
import { shadeToast } from '@/shade/lib/toasts';
import { t, tf } from '@/shade/strings';

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  meetingId: string;
  folderPath: string | null;
  /** У встречи уже есть итоги: после успеха предложить их обновить. */
  hasSummary: boolean;
  /** Текст обновлён: перечитать встречу. */
  onDone: () => void;
  onUpdateSummary: () => void;
}

const log = (message: string, extra?: unknown) =>
  extra === undefined ? console.info('[shade] распознать заново:', message) : console.info('[shade] распознать заново:', message, extra);

export function RerecognizeDialog({ open, onOpenChange, meetingId, folderPath, hasSummary, onDone, onUpdateSummary }: Props) {
  useLang();
  const { transcriptModelConfig, selectedLanguage } = useConfig();
  const [phase, dispatch] = useReducer(nextPhase, 'confirm' as RerecPhase);
  const [variant, setVariant] = useState<SpeechVariant>(() =>
    initialVariant(transcriptModelConfig?.provider, transcriptModelConfig?.model, selectedLanguage, getLang()),
  );
  const spec = rerecSpec(variant, transcriptModelConfig?.model);
  const model = useSpeechModel(spec);
  const [progress, setProgress] = useState(0);
  const [segments, setSegments] = useState(0);
  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;
  // Окно закрыли, пока шла работа: о результате говорит уведомление
  const openRef = useRef(open);
  openRef.current = open;
  const summaryRef = useRef({ hasSummary, update: onUpdateSummary });
  summaryRef.current = { hasSummary, update: onUpdateSummary };

  // Свежее окно каждый раз, вариант из настроек
  useEffect(() => {
    if (!open) return;
    dispatch({ kind: 'reset' });
    setProgress(0);
    setVariant(initialVariant(transcriptModelConfig?.provider, transcriptModelConfig?.model, selectedLanguage, getLang()));
    // настройки читаем в момент открытия
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // События ядра: ход, готово, ошибка (только по этой встрече)
  useEffect(() => {
    const offs: Promise<UnlistenFn>[] = [
      listen<{ meeting_id: string; progress_percentage: number }>('retranscription-progress', (e) => {
        if (e.payload.meeting_id !== meetingId) return;
        setProgress(e.payload.progress_percentage);
        dispatch({ kind: 'running' });
      }),
      listen<{ meeting_id: string; segments_count: number }>('retranscription-complete', (e) => {
        if (e.payload.meeting_id !== meetingId) return;
        setSegments(e.payload.segments_count);
        dispatch({ kind: 'complete' });
        onDoneRef.current();
        // Автоматический переход «Услышан английский» говорит своей карточкой
        if (!openRef.current && !isAutoRerecognizing(meetingId)) {
          const { hasSummary: has, update } = summaryRef.current;
          shadeToast.success(t('rerecDone'), {
            description: has ? t('rerecDoneSummary') : undefined,
            action: has ? { label: t('rerecUpdateSummary'), onClick: () => update() } : undefined,
          });
        }
      }),
      listen<{ meeting_id: string; error: string }>('retranscription-error', (e) => {
        if (e.payload.meeting_id !== meetingId) return;
        log('ошибка ядра', e.payload.error);
        dispatch({ kind: 'error', message: e.payload.error });
        if (!openRef.current && !isAutoRerecognizing(meetingId) && classifyFailure(e.payload.error) !== 'stopped') {
          shadeToast.error(t('rerecFailed'), { description: t('rerecFailedHint') });
        }
      }),
    ];
    return () => {
      offs.forEach((p) => void p.then((off) => off()));
    };
  }, [meetingId]);

  /** Проверить модель варианта и запустить. Любой отказ команды разбирается теми же словами, что событие ядра. */
  const begin = async () => {
    if (!folderPath) return;
    dispatch({ kind: 'start' });
    const target = rerecTarget(variant, selectedLanguage, transcriptModelConfig?.model);
    try {
      if (!(await checkSpeechModel(spec))) {
        dispatch({ kind: 'error', message: `model-missing:${spec.model}` });
        return;
      }
      log(`старт: ${target.provider}/${target.model}, язык ${target.language}`);
      await invoke('start_retranscription_command', {
        meetingId,
        meetingFolderPath: folderPath,
        language: target.language,
        model: target.model,
        provider: target.provider,
      });
      dispatch({ kind: 'model-ready' });
    } catch (error) {
      log('команда отказала', error);
      dispatch({ kind: 'error', message: error });
    }
  };
  const beginRef = useRef(begin);
  beginRef.current = begin;

  // Модель скачалась по кнопке в окне: начать распознавание; не скачалась: сказать об этом
  useEffect(() => {
    if (phase !== 'downloading') return;
    if (model.state.ready) {
      log('модель скачана, начинаем');
      void beginRef.current();
    } else if (model.state.failed) {
      dispatch({ kind: 'download-failed' });
    }
  }, [phase, model.state.ready, model.state.failed]);

  const download = () => {
    dispatch({ kind: 'download' });
    if (model.state.failed) model.retry();
    else void ensureSpeechModel(spec);
  };

  const stop = () => {
    invoke('cancel_retranscription_command').catch((error) => log('остановка не удалась', error));
  };

  const busy = isBusy(phase);
  const withWords = parseWords(readWords()).length > 0;
  const downloadFailed = phase === 'model-missing' && model.state.failed;

  return (
    // Закрытие окна во время работы только прячет окно: ядро продолжает, текст заменится по готовности
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent aria-busy={busy}>
        {phase === 'confirm' && (
          <>
            <DialogTitle>{t('rerecTitle')}</DialogTitle>
            <DialogDescription>{withWords ? t('rerecBodyWords') : t('rerecBody')}</DialogDescription>
            <div className="mt-4">
              <span className="mb-2 block text-sm font-medium">{t('rerecVariant')}</span>
              <LangOptions
                value={variant === 'other' ? null : langKind(targetOf(variant, null).language)}
                onChange={(kind) => setVariant(autoVariant(codeOfKind(kind, null)))}
                label={t('rerecVariant')}
              />
            </div>
            <DialogFooter>
              <DialogClose asChild>
                <Button variant="outline" size="main">
                  {t('cancel')}
                </Button>
              </DialogClose>
              <Button size="main" onClick={() => void begin()} disabled={!folderPath}>
                <ArrowClockwise />
                {t('rerecStart')}
              </Button>
            </DialogFooter>
          </>
        )}

        {(phase === 'checking' || phase === 'running') && (
          <>
            <DialogTitle>{t('rerecRunning')}</DialogTitle>
            <DialogDescription>{t('rerecRunningHint')}</DialogDescription>
            <div className="mt-4 flex items-center gap-3" role="status" aria-live="polite">
              <Spinner />
              <div className="h-2 flex-1 overflow-hidden rounded-full bg-foreground/15" aria-hidden>
                <div className="h-full rounded-full bg-foreground/70 transition-[width]" style={{ width: `${Math.max(progress, 3)}%` }} />
              </div>
              <span className="tabular w-10 text-right text-sm text-muted-foreground">{progress}%</span>
            </div>
            <DialogFooter>
              <Button variant="outline" size="main" onClick={stop}>
                {t('rerecStop')}
              </Button>
            </DialogFooter>
          </>
        )}

        {(phase === 'model-missing' || phase === 'downloading') && (
          <>
            <DialogTitle>{downloadFailed ? t('rerecDownloadFailed') : t('rerecModelMissing')}</DialogTitle>
            <DialogDescription>
              {downloadFailed ? t('rerecDownloadFailedHint') : tf('rerecModelMissingHint', { name: engineName(spec.provider, spec.model) })}
            </DialogDescription>
            {phase === 'downloading' && (
              <div className="mt-4 flex items-center gap-3" role="status" aria-live="polite">
                <Spinner />
                <span className="text-sm text-muted-foreground">{tf('rerecDownloading', { p: Math.round(model.state.percent) })}</span>
              </div>
            )}
            <DialogFooter>
              <DialogClose asChild>
                <Button variant="outline" size="main">
                  {t('cancel')}
                </Button>
              </DialogClose>
              <Button size="main" onClick={download} disabled={phase === 'downloading'}>
                <DownloadSimple />
                {downloadFailed ? t('retry') : tf('modelDownloadSize', { size: modelSize(spec.mb) })}
              </Button>
            </DialogFooter>
          </>
        )}

        {phase === 'done' && (
          <>
            <DialogTitle>{t('rerecDone')}</DialogTitle>
            <DialogDescription>{tf('rerecDoneHint', { n: segments })}</DialogDescription>
            {hasSummary && <p className="text-sm text-muted-foreground">{t('rerecDoneSummary')}</p>}
            <DialogFooter>
              <DialogClose asChild>
                <Button variant="outline" size="main">
                  {hasSummary ? t('rerecLater') : t('close')}
                </Button>
              </DialogClose>
              {hasSummary && (
                <Button
                  size="main"
                  onClick={() => {
                    onOpenChange(false);
                    onUpdateSummary();
                  }}
                >
                  {t('rerecUpdateSummary')}
                </Button>
              )}
            </DialogFooter>
          </>
        )}

        {(phase === 'stopped' || phase === 'recording' || phase === 'busy' || phase === 'no-text' || phase === 'failed') && (
          <>
            <DialogTitle className="flex items-center gap-2">
              <Warning aria-hidden className="size-5 shrink-0" />
              {phase === 'stopped'
                ? t('rerecStopped')
                : phase === 'recording'
                  ? t('rerecRecording')
                  : phase === 'busy'
                    ? t('rerecBusy')
                    : phase === 'no-text'
                      ? t('rerecNoText')
                      : t('rerecFailed')}
            </DialogTitle>
            <DialogDescription>
              {phase === 'recording'
                ? t('rerecRecordingHint')
                : phase === 'busy'
                  ? t('rerecBusyHint')
                  : phase === 'no-text'
                    ? t('rerecNoTextHint')
                    : t('rerecFailedHint')}
            </DialogDescription>
            <DialogFooter>
              <DialogClose asChild>
                <Button variant="outline" size="main">
                  {t('close')}
                </Button>
              </DialogClose>
              {phase !== 'busy' && (
                <Button size="main" onClick={() => dispatch({ kind: 'reset' })}>
                  <ArrowClockwise />
                  {t('retry')}
                </Button>
              )}
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
