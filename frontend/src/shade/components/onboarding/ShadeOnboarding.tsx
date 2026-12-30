// Первый запуск Shade: до трёх шагов, около минуты, одна плитка по центру.
// 1. Живой показ работы (запись → текст → итоги) и «Начать». Загрузка моделей стартует уже здесь.
// 2. «Доступ к звуку» (только macOS): показ запроса macOS и две карточки, микрофон обязателен.
// 3. «Почти готово»: «Язык встреч» одним выбором и прогресс модели распознавания; пропускается, если
//    модель «Авто» для языка по умолчанию уже скачана.
//
// Модель распознавания: только модель «Авто» для выбранного языка встреч (lib/speech-choice.ts).
// Язык встреч по умолчанию по языку интерфейса (DEFAULT_MEETING_LANGS): русский интерфейс: «Русский»
// (GigaAM), английский: «English» (Whisper Turbo). Parakeet оригинала больше не качается. Сменили
// язык на шаге 3: прежняя загрузка отменяется, начинается загрузка модели нового варианта. complete_onboarding ядра записывает Parakeet, поэтому сразу
// после него записываем движок и язык варианта; не записалось: «Не удалось сохранить настройки»
// и «Повторить», иначе приложение осталось бы на нескачанном Parakeet.
//
// Остальная логика и данные из OnboardingContext оригинала (useOnboarding): те же команды и
// события ядра с теми же аргументами. Отличия от мастера оригинала:
// - у каждого вызова ядра предел времени (SLOW_MS), после него «Продолжить всё равно»;
// - в конце нет window.location.reload(): перезагрузка в окне Tauri на macOS зависала.
//   Завершение через completeOnboarding() и onComplete, layout заново монтирует провайдеры
//   (key), чтобы они прочитали сохранённые настройки, а экран плавно уходит в приложение.
'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useOnboarding } from '@/contexts/OnboardingContext';
import { useConfig } from '@/contexts/ConfigContext';
import type { TranscriptModelProps } from '@/types/settings';
import { ShadeIcons } from '@/shade/components/ShadeIcons';
import { WindowBar } from '@/shade/components/WindowBar';
import { Button } from '@/shade/components/ui/button';
import { cn } from '@/shade/lib/utils';
import { SlowError, detectMac, obLog, withTimeout } from '@/shade/lib/onboarding';
import { t } from '@/shade/strings';
import { HelloStep } from './HelloStep';
import { AccessStep } from './AccessStep';
import { ReadyStep } from './ReadyStep';
import { getLang, useLang } from '@/shade/lib/lang';
import { cancelSpeechModel, checkSpeechModel, ensureSpeechModel, saveSpeechModel, useSpeechModel } from '@/shade/lib/speech-model';
import { prefersRussian } from '@/shade/lib/speech-choice';
import { systemLanguageCode } from '@/shade/lib/system-language';
import { chooseVariant as chooseSpeechVariant, clearPending } from '@/shade/lib/speech-switch';
import { defaultVariant, modelOf, saveOfferAnswer, targetOf, TINYASR_SPEC, type SpeechVariant } from '@/shade/lib/speech-variant';
/** Уход шага (размытие и сдвиг) перед появлением следующего, мс; как .shade-ob-out в globals.css. */
const STEP_OUT_MS = 200;
/** Уход всего экрана в приложение, мс; как .shade-ob-exit. */
const EXIT_MS = 260;
/**
 * Загрузка стартует, когда OnboardingContext прочитал состояние моделей с диска (иначе уже
 * скачанная модель пошла бы качаться заново). Признак: ядро назвало модель для итогов.
 * Если его нет, через это время всё равно стартуем.
 */
const START_FALLBACK_MS = 4000;
type StepId = 'hello' | 'access' | 'ready';
export type FinishState = 'idle' | 'saving' | 'slow' | 'failed';


const reducedMotion = () => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

export function ShadeOnboarding({ onComplete }: { onComplete: () => void }) {
  const ob = useOnboarding();
  const { selectedSummaryModel, summaryModelDownloaded, startBackgroundDownloads } = ob;
  const { selectedLanguage, setSelectedLanguage, setTranscriptModelConfig } = useConfig();

  const [isMac, setIsMac] = useState<boolean | null>(null);
  useEffect(() => {
    void detectMac().then((mac) => {
      setIsMac(mac);
      obLog(`платформа: ${mac ? 'macOS, нужен доступ к звуку' : 'не macOS, доступ к звуку не нужен'}`);
    });
  }, []);

  // ─── Загрузка моделей: с первого экрана ───
  // Вариант «Авто» по языку встреч: по умолчанию русский, если русский интерфейс или Mac (prefersRussian),
  // язык меняется на шаге 3
  const [variant, setVariant] = useState<SpeechVariant>(() => defaultVariant(prefersRussian(getLang(), systemLanguageCode()) ? 'ru' : getLang()));
  const variantRef = useRef(variant);
  variantRef.current = variant;
  const spec = modelOf(variant);
  const model = useSpeechModel(spec);
  const downloadsStarted = useRef(false);
  const summaryStarted = useRef(false);
  const [downloadsOn, setDownloadsOn] = useState(false);

  // Скачана ли уже модель варианта (повторный первый запуск): тогда шаг 3 не нужен
  useEffect(() => {
    void checkSpeechModel(modelOf(variantRef.current));
  }, []);

  const startDownloads = useCallback(() => {
    if (downloadsStarted.current) return;
    downloadsStarted.current = true;
    setDownloadsOn(true);
    obLog(`загрузка модели распознавания: ${modelOf(variantRef.current).model}`);
    void ensureSpeechModel(modelOf(variantRef.current));
    // TinyASR (34 МБ) скачается первой: записывать можно, не дожидаясь основной модели
    void ensureSpeechModel(TINYASR_SPEC);
  }, []);

  const chooseVariant = useCallback(
    (next: SpeechVariant) => {
      const before = modelOf(variantRef.current);
      setVariant(next);
      const after = modelOf(next);
      if (before.model === after.model) return;
      // Качается только модель выбранного варианта
      obLog(`вариант «${next}»: загрузка ${after.model} вместо ${before.model}`);
      cancelSpeechModel(before);
      void ensureSpeechModel(after);
    },
    [],
  );

  // Старт на первом экране: как только контекст прочитал модели с диска, или по запасному таймеру
  useEffect(() => {
    if (selectedSummaryModel) startDownloads();
  }, [selectedSummaryModel, startDownloads]);
  useEffect(() => {
    const timer = window.setTimeout(startDownloads, START_FALLBACK_MS);
    return () => window.clearTimeout(timer);
  }, [startDownloads]);

  // Модель для итогов: как только ядро назвало рекомендованную (selectedSummaryModel)
  useEffect(() => {
    if (!downloadsOn || summaryStarted.current || !selectedSummaryModel || summaryModelDownloaded) return;
    summaryStarted.current = true;
    obLog(`загрузка модели для итогов: старт (${selectedSummaryModel})`);
    startBackgroundDownloads({ includeParakeet: false, includeSummary: true, summaryModel: selectedSummaryModel }).catch((error) =>
      obLog('загрузка модели для итогов не началась', error),
    );
  }, [downloadsOn, selectedSummaryModel, summaryModelDownloaded, startBackgroundDownloads]);

  const speech = model.state;
  const speechReady = model.state.ready;

  /** Записать движок и язык варианта поверх Parakeet из complete_onboarding. */
  const saveVariant = useCallback(async () => {
    const target = targetOf(variantRef.current, selectedLanguage);
    try {
      await saveSpeechModel(target);
    } catch (error) {
      // Не записалось: вариант ждёт в фоне (SpeechKeeper запишет его, когда откроется приложение),
      // даже если человек нажмёт «Продолжить всё равно»
      chooseSpeechVariant(variantRef.current, { provider: 'parakeet', model: null, language: selectedLanguage });
      throw error;
    }
    // ConfigContext прочитал настройки ядра при запуске (Parakeet из complete_onboarding): без этого
    // настройки показали бы «Выбрано вручную: Parakeet», а проверка перед записью искала бы его модель
    setTranscriptModelConfig({ provider: target.provider as TranscriptModelProps['provider'], model: target.model, apiKey: null });
    if (selectedLanguage !== target.language) setSelectedLanguage(target.language);
    clearPending();
    // Вариант выбран здесь: предложение GigaAM этой установке не нужно
    saveOfferAnswer('onboarding');
    obLog(`распознавание: ${target.provider}/${target.model}, язык ${target.language}`);
  }, [selectedLanguage, setSelectedLanguage, setTranscriptModelConfig]);

  // ─── Завершение без перезагрузки ───
  const [finish, setFinish] = useState<FinishState>('idle');
  const [exiting, setExiting] = useState(false);
  const left = useRef(false);
  const saving = useRef(false);

  const leave = useCallback(
    (how: 'saved' | 'anyway') => {
      if (left.current) return;
      left.current = true;
      if (how === 'anyway') {
        obLog(
          'продолжили без сохранения: complete_onboarding не ответил или упал. Если он так и не сохранится, этот экран покажется при следующем запуске',
        );
      } else {
        obLog('готово, переходим в приложение');
      }
      // Тосты загрузки, скрытые на этом экране (.shade-onboarding), не всплывают в приложении задним
      // числом («Модель распознавания: загрузка завершена»); идущая загрузка итогов покажет свой тост заново
      toast.dismiss();
      setExiting(true);
      window.setTimeout(onComplete, reducedMotion() ? 0 : EXIT_MS);
    },
    [onComplete],
  );

  const complete = useCallback(() => {
    if (saving.current || left.current) return;
    saving.current = true;
    setFinish('saving');
    withTimeout(
      'completeOnboarding',
      async () => {
        await ob.completeOnboarding();
        await saveVariant();
      },
      () => {
        // Поздний ответ: настройки сохранились, человек ещё ждёт на экране
        obLog('complete_onboarding ответил поздно, настройки сохранены');
        leave('saved');
      },
    )
      .then(() => leave('saved'))
      .catch((error) => {
        if (error instanceof SlowError) {
          setFinish('slow'); // ждём дальше, поздний ответ уведёт в приложение сам
        } else {
          saving.current = false;
          setFinish('failed');
        }
      });
  }, [ob, leave, saveVariant]);

  // ─── Шаги и плавная смена ───
  const [step, setStep] = useState<StepId>('hello');
  const [leaving, setLeaving] = useState(false);
  const steps = useMemo<StepId[]>(() => {
    const list: StepId[] = ['hello'];
    if (isMac) list.push('access');
    // «Почти готово» не нужен, если модель распознавания уже есть (но не убираем экран из-под человека)
    if (!speechReady || step === 'ready') list.push('ready');
    return list;
  }, [isMac, speechReady, step]);

  const next = useCallback(() => {
    const following = steps[steps.indexOf(step) + 1];
    if (!following) {
      complete();
      return;
    }
    obLog(`шаг: ${following}`);
    setLeaving(true);
    window.setTimeout(
      () => {
        setStep(following);
        setLeaving(false);
      },
      reducedMotion() ? 0 : STEP_OUT_MS,
    );
  }, [steps, step, complete]);

  const busy = finish === 'saving' || finish === 'slow';

  return (
    <ShadeIcons>
      {/* .shade-onboarding: пока открыт этот экран, тосты загрузки моделей скрыты (globals.css) */}
      <div data-tauri-drag-region className="shade-onboarding fixed inset-0 flex flex-col bg-background">
        {/* Подложка кнопок окна на том же месте, что в приложении */}
        <div data-tauri-drag-region className="absolute left-2 top-2">
          <WindowBar />
        </div>
        {/* Прокрутка начинается под кнопками окна (36 px): в низком окне содержимое не заезжает под них */}
        <div data-tauri-drag-region className="shade-scroll mt-9 flex min-h-0 flex-1 pb-4 pl-4 pr-1.5 pt-1">
          <div className={cn('m-auto w-full max-w-[600px]', exiting && 'shade-ob-exit')}>
            <StepDots count={steps.length} current={Math.max(0, steps.indexOf(step))} />
            <section className="mt-4 rounded-tile bg-card p-5">
              <div key={step} className={leaving ? 'shade-ob-out' : 'shade-ob-in'}>
                {step === 'hello' ? (
                  <HelloStep
                    ready={isMac !== null}
                    busy={busy}
                    onStart={() => {
                      startDownloads();
                      next();
                    }}
                  />
                ) : step === 'access' ? (
                  <AccessStep
                    busy={busy}
                    last={steps[steps.length - 1] === 'access'}
                    onContinue={next}
                    onLater={() => {
                      ob.setPermissionsSkipped(true);
                      next();
                    }}
                  />
                ) : (
                  <ReadyStep
                    speech={speech}
                    variant={variant}
                    onVariant={chooseVariant}
                    summaryReady={summaryModelDownloaded}
                    busy={busy}
                    onRetry={model.retry}
                    onOpen={next}
                  />
                )}
              </div>
              {(finish === 'slow' || finish === 'failed') && (
                <div className="shade-ob-in mt-6">
                  <FinishNote state={finish} onRetry={complete} onAnyway={() => leave('anyway')} />
                </div>
              )}
            </section>
          </div>
        </div>
      </div>
    </ShadeIcons>
  );
}

function StepDots({ count, current }: { count: number; current: number }) {
  useLang();
  if (count < 2) return null;
  const label = t('obStepOf').replace('{n}', String(current + 1)).replace('{total}', String(count));
  return (
    <div role="img" aria-label={label} className="flex items-center justify-center gap-2">
      {Array.from({ length: count }, (_, i) => (
        <span
          key={i}
          className={cn(
            'shade-ob-dot h-2 rounded-full',
            i === current ? 'w-6 bg-[hsl(var(--primary-edge))]' : i < current ? 'w-2 bg-foreground/40' : 'w-2 bg-foreground/15',
          )}
        />
      ))}
    </div>
  );
}

function FinishNote({ state, onRetry, onAnyway }: { state: 'slow' | 'failed'; onRetry: () => void; onAnyway: () => void }) {
  useLang();
  return (
    <div role="status" className="flex flex-col items-center gap-3 text-center">
      <p className="text-[13px] leading-5 text-muted-foreground">
        {state === 'slow' ? t('obSaveSlow') : t('obSaveFailed')} {t('obNextRunNote')}
      </p>
      <div className="flex flex-wrap justify-center gap-2">
        {state === 'failed' && (
          <Button variant="outline" onClick={onRetry}>
            {t('retry')}
          </Button>
        )}
        <Button variant="outline" onClick={onAnyway}>
          {t('obContinueAnyway')}
        </Button>
      </div>
    </div>
  );
}
