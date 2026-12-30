'use client';

// Без разметки: следит за распознаванием в фоне, пока открыто приложение (app/layout.tsx).
//  1. Ожидающий вариант (lib/speech-switch.ts): докачивает его модель после перезапуска и, когда
//     она готова, записывает движок и язык. До этого распознаёт прежний движок.
//  2. Замена модели на запись (событие ядра `transcription-engine-fallback`): карточка в стопке
//     «Распознаёт TinyASR · GigaAM ещё скачивается» с переходом в настройки. Запись идёт.
//  3. Предложение GigaAM (один раз) тем, у кого язык встреч русский и кто пользовался Shade до
//     этой версии. Крестик: отказ запоминается. «Попробовать»: выбор варианта «Русский», модель
//     качается, настройки распознавания открываются, чтобы был виден ход загрузки.
//  4. «Услышан английский» (lib/english-heard.ts): даёт потоку прочитать выбранный вариант (движок поток не меняет) и,
//     пока выбрана GigaAM или TinyASR, молча качает модель определителя языка (Whisper tiny, 75 МБ).
//     Не скачалась: английский не проверяется, запись и текст GigaAM идут как раньше.
//  5. Перевод с Parakeet первого запуска (lib/parakeet-migration.ts): вместо предложения GigaAM
//     модель по языку интерфейса качается в фоне, потом одна карточка «Распознавание обновлено».
//  6. Ручная модель из «Другие модели», которая качается (lib/speech-choice-app.ts): когда скачана,
//     записывает её. До этого распознаёт прежняя.
//  7. Модель черновика живого текста (TinyASR, 34 МБ, lib/live-draft.ts): молча качается, если язык
//     встреч русский или английский. Не скачалась: живой текст идёт кусками, как раньше.

import { useEffect, useMemo, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { useConfig } from '@/contexts/ConfigContext';
import type { TranscriptModelProps } from '@/types/settings';
import { corner } from '@/shade/lib/corner';
import { useLang } from '@/shade/lib/lang';
import { useRecordingControls } from '@/shade/lib/recording-controls';
import { ensureSpeechModel, saveSpeechModel, useSpeechModel } from '@/shade/lib/speech-model';
import { GUARD_SPEC, setEnglishEnv } from '@/shade/lib/english-heard';
import { previewEnglishCard } from '@/shade/lib/english-heard-app';
import { chooseVariant, clearPending, isStale, pendingModel, readPending, targetForPending, usePendingVariant } from '@/shade/lib/speech-switch';
import { settleManual, useManualPending } from '@/shade/lib/speech-choice-app';
import { previewConflictCard, useSpeechChoice } from '@/shade/components/SpeechChoice';
import { isFirstRunParakeet, migrateFromParakeet, readMigrationMark } from '@/shade/lib/parakeet-migration';
import { migrationDeps, previewMigrationCard } from '@/shade/lib/parakeet-migration-app';
import {
  fallbackKind,
  GIGAAM_SPEC,
  readOfferAnswer,
  saveOfferAnswer,
  shouldOfferGigaam,
  TINYASR_SPEC,
  wantsDraft,
  wantsGuard,
  WHISPER_TURBO_SPEC,
  type FallbackKind,
  type SpeechTarget,
} from '@/shade/lib/speech-variant';
import { engineName } from '@/shade/lib/speech-names';
import { shadeToast } from '@/shade/lib/toasts';
import { t, tf, type StringKey } from '@/shade/strings';

const SETTINGS = '/settings?tab=transcription';
/** Предложение не в первую секунду запуска: сначала встаёт приложение. */
const OFFER_DELAY_MS = 2500;

const FALLBACK_HINT: Record<FallbackKind, StringKey> = {
  missing: 'fallbackMissing',
  downloading: 'fallbackDownloading',
  damaged: 'fallbackDamaged',
  load_failed: 'fallbackLoadFailed',
};

const log = (message: string, extra?: unknown) =>
  extra === undefined ? console.info('[shade] распознавание:', message) : console.info('[shade] распознавание:', message, extra);

export function SpeechKeeper() {
  useLang();
  const router = useRouter();
  const { transcriptModelConfig, setTranscriptModelConfig, selectedLanguage, setSelectedLanguage } = useConfig();
  const { isRecording } = useRecordingControls();
  const pending = usePendingVariant();
  const model = useSpeechModel(pending ? pendingModel(pending) : WHISPER_TURBO_SPEC);

  const current = { provider: transcriptModelConfig?.provider, model: transcriptModelConfig?.model, language: selectedLanguage };
  const currentRef = useRef(current);
  currentRef.current = current;

  // Движок и язык сразу (модель уже скачана вызывающим), без тоста «Вариант включён»: о переходе
  // говорит своя карточка («Услышан английский», «Распознавание обновлено»)
  const applyRef = useRef<(target: SpeechTarget) => Promise<void>>(async () => undefined);
  applyRef.current = async (target: SpeechTarget) => {
    await saveSpeechModel(target);
    setTranscriptModelConfig({ provider: target.provider as TranscriptModelProps['provider'], model: target.model, apiKey: null });
    if (currentRef.current.language !== target.language) setSelectedLanguage(target.language);
    clearPending();
    log(`движок записан: ${target.provider}/${target.model}, язык ${target.language}`);
  };
  const speechEnv = useMemo(() => ({ current: () => currentRef.current, applyEngine: (t: SpeechTarget) => applyRef.current(t) }), []);

  // 1. Ожидание: устарело (выбрали вручную) - снять; иначе докачать модель
  useEffect(() => {
    if (!pending || !transcriptModelConfig) return;
    if (isStale(pending, currentRef.current)) {
      log(`ожидание «${pending.variant}» снято: движок выбран вручную`);
      clearPending();
      return;
    }
    void model.start();
    // model.start зависит только от модели ожидания
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pending, transcriptModelConfig?.provider, transcriptModelConfig?.model]);

  // Модель скачана: записать движок и язык
  const applying = useRef(false);
  useEffect(() => {
    if (!pending || !model.state.ready || applying.current || !transcriptModelConfig) return;
    applying.current = true;
    const target = targetForPending(pending, currentRef.current);
    saveSpeechModel(target)
      .then(() => {
        setTranscriptModelConfig({ provider: target.provider as TranscriptModelProps['provider'], model: target.model, apiKey: null });
        if (currentRef.current.language !== target.language) setSelectedLanguage(target.language);
        clearPending();
        shadeToast.success(tf('variantSwitched', { name: engineName(target.provider, target.model) }));
        log(`вариант «${pending.variant}» применён: ${target.provider}/${target.model}, язык ${target.language}`);
      })
      .catch((error) => {
        // Настройка не записалась: остаётся прежний движок, ожидание снимаем, чтобы не повторять по кругу
        clearPending();
        shadeToast.error(t('engineSwitchFailed'), { description: String(error) });
      })
      .finally(() => {
        applying.current = false;
      });
  }, [pending, model.state.ready, transcriptModelConfig, setTranscriptModelConfig, setSelectedLanguage]);

  // 6. Ручная модель докачалась: записать (или снять, если движок сменили иначе)
  const manual = useManualPending();
  const manualModel = useSpeechModel(manual?.spec ?? WHISPER_TURBO_SPEC);
  const { deps: choiceDeps } = useSpeechChoice();
  useEffect(() => {
    if (!manual || !transcriptModelConfig) return;
    void settleManual(currentRef.current, manualModel.state.ready, choiceDeps).then((result) => {
      if (result === 'applied') shadeToast.success(tf('variantSwitched', { name: engineName(manual.spec.provider, manual.spec.model) }));
      else if (result === 'failed') shadeToast.error(t('engineSwitchFailed'));
      else if (result === 'stale') log(`ручная модель ${manual.spec.model} снята: движок сменили иначе`);
    });
  }, [manual, manualModel.state.ready, transcriptModelConfig, choiceDeps]);

  // 2. Выбранная модель не готова, эту запись распознаёт другая
  useEffect(() => {
    const off = listen<{ from?: string; to?: string; kind?: string; reason?: string }>('transcription-engine-fallback', (event) => {
      const { from, to, kind, reason } = event.payload ?? {};
      const name = engineName(from ?? currentRef.current.provider, currentRef.current.model);
      log(`${name} не готова, запись на ${to}`, reason);
      corner.show({
        id: 'gigaam-fallback',
        timeout: null,
        view: {
          // Модель ещё качается - это ход дела, а не сбой: красный значок только у настоящей поломки
          icon: fallbackKind(kind) === 'downloading' ? 'info' : 'problem',
          title: tf('fallbackTitle', { engine: engineName(to ?? '', null) }),
          hint: tf(FALLBACK_HINT[fallbackKind(kind)], { name }),
          action: { label: t('fallbackAction'), onClick: () => router.push(SETTINGS) },
        },
      });
    });
    return () => {
      void off.then((fn) => fn()).catch(() => undefined);
    };
  }, [router]);

  // 3. Предложение GigaAM: один раз за запуск проверяем, не во время записи
  const offered = useRef(false);
  /** Карточку убрало приложение (началась запись), а не человек: это не отказ. */
  const offerBySystem = useRef(false);
  useEffect(() => {
    if (offered.current || isRecording || !transcriptModelConfig) return;
    const timer = window.setTimeout(() => {
      if (offered.current) return;
      offered.current = true;
      void invoke<{ provider?: string; model?: string } | null>('api_get_transcript_config')
        .catch(() => null)
        .then((config) => {
          // 5. Parakeet первого запуска: перевод на языки встреч вместо предложения GigaAM
          if (
            isFirstRunParakeet({
              provider: config?.provider,
              model: config?.model,
              offerAnswer: readOfferAnswer(),
              pending: readPending() !== null,
              mark: readMigrationMark(),
            })
          ) {
            void migrateFromParakeet(speechEnv, migrationDeps);
            return;
          }
          const show = shouldOfferGigaam({
            answer: readOfferAnswer(),
            provider: config?.provider,
            language: currentRef.current.language,
            onboarded: true,
            recording: false,
          });
          if (!show) return;
          log('предложение GigaAM показано');
          let accepted = false;
          corner.show({
            id: 'gigaam-offer',
            timeout: null,
            view: {
              icon: 'info',
              title: t('offerTitle'),
              hint: tf('offerHint', { mb: GIGAAM_SPEC.mb }),
              action: {
                label: t('offerAction'),
                onClick: () => {
                  accepted = true;
                  saveOfferAnswer('accepted');
                  chooseVariant('ru', currentRef.current);
                  router.push(SETTINGS);
                },
              },
            },
            onDismiss: () => {
              if (accepted || offerBySystem.current) return;
              saveOfferAnswer('declined');
              log('от GigaAM отказались, больше не предлагаем');
            },
          });
        });
    }, OFFER_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [isRecording, transcriptModelConfig, router, speechEnv]);

  // 4. «Услышан английский»: движок и язык пишутся сразу (модель уже скачана потоком), без тоста
  // «Вариант включён»: о переходе говорит одна карточка потока
  useEffect(() => {
    setEnglishEnv(speechEnv);
    return () => setEnglishEnv(null);
  }, [speechEnv]);
  useEffect(() => {
    const timer = window.setTimeout(() => {
      previewEnglishCard();
      previewMigrationCard();
      previewConflictCard();
    }, OFFER_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, []);

  const guardWanted = wantsGuard(transcriptModelConfig?.provider, transcriptModelConfig?.model, selectedLanguage);
  useEffect(() => {
    if (guardWanted && !isRecording) void ensureSpeechModel(GUARD_SPEC);
  }, [guardWanted, isRecording]);

  // 7. Черновик живого текста
  const draftWanted = Boolean(transcriptModelConfig) && wantsDraft(transcriptModelConfig?.provider, selectedLanguage);
  useEffect(() => {
    if (draftWanted && !isRecording) void ensureSpeechModel(TINYASR_SPEC);
  }, [draftWanted, isRecording]);

  // Запись началась, а предложение висит: убрать, вернётся при следующем запуске
  useEffect(() => {
    if (!isRecording || !corner.has('gigaam-offer')) return;
    offerBySystem.current = true;
    corner.dismiss('gigaam-offer');
  }, [isRecording]);

  return null;
}
