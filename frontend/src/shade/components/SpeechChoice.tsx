'use client';

// Язык встреч и модель распознавания (решение владельца 04.12.2026, docs/ui/settings.md):
//  - MeetingLanguage: один выбор «Русский», «English», «Русский и английский», «Другой…» (Настройки →
//    Общие). LangOptions: те же три первых пункта на первом запуске и в «Распознать заново».
//  - ModelChoice: «Авто» и карточки моделей (Настройки → Распознавание), «Удалить» у скачанной ненужной. Правила: lib/speech-choice.ts,
//    исполнение: lib/speech-choice-app.ts.

import { useEffect, useId, useMemo, useState, type ReactNode } from 'react';
import { CaretDown, Trash } from '@phosphor-icons/react';
import { useConfig } from '@/contexts/ConfigContext';
import type { TranscriptModelProps } from '@/components/TranscriptSettings';
import { LANGUAGES } from '@/constants/languages';
import { Button } from '@/shade/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from '@/shade/components/ui/dialog';
import { Spinner } from '@/shade/components/ui/spinner';
import { corner } from '@/shade/lib/corner';
import { locale, useLang } from '@/shade/lib/lang';
import { useRecordingControls } from '@/shade/lib/recording-controls';
import {
  autoModelId,
  codeOfKind,
  deletable,
  langKind,
  MAIN_MODELS,
  modelChoiceOf,
  OTHER_MODELS,
  shownSpeech,
  specOf,
  unfitReason,
  type LangKind,
  type ModelId,
  type Speech,
  type Unfit,
} from '@/shade/lib/speech-choice';
import { chooseLanguage, chooseModel, pendingView, useManualPending, type ChoiceDeps, type ConflictCard } from '@/shade/lib/speech-choice-app';
import { cancelSpeechModel, checkSpeechModel, deleteSpeechModel, ensureSpeechModel, saveSpeechModel, useSpeechModel } from '@/shade/lib/speech-model';
import { engineName, MODEL_NAME } from '@/shade/lib/speech-names';
import { chooseVariant, clearPending, pendingModel, readPending, usePendingVariant } from '@/shade/lib/speech-switch';
import type { SpeechModelSpec, SpeechTarget } from '@/shade/lib/speech-variant';
import { cn } from '@/shade/lib/utils';
import { t, tf, type StringKey } from '@/shade/strings';

const log = (message: string, extra?: unknown) =>
  extra === undefined ? console.info('[shade] язык и модель:', message) : console.info('[shade] язык и модель:', message, extra);

export const SELECT =
  'h-12 w-full appearance-none rounded-full bg-muted px-5 text-[15px] text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50';

// ─── Названия языков ───

/** Название языка по коду: Intl на языке интерфейса («немецкий»); `auto` и перевод из словаря. */
export function languageName(code: string, capital = true): string {
  if (code === 'auto') return t('speechLangAuto');
  if (code === 'auto-translate') return t('languageAutoTranslate');
  if (code === 'ru') return t('langOptRu');
  if (code === 'en') return t('langOptEn');
  if (langKind(code) === 'ru-en') return t('langOptRuEn');
  let name: string | undefined;
  try {
    name = new Intl.DisplayNames([locale()], { type: 'language' }).of(code);
  } catch {
    name = undefined;
  }
  name = name && name !== code ? name : (LANGUAGES.find((l) => l.code === code)?.name ?? code);
  return capital ? name.charAt(0).toLocaleUpperCase(locale()) + name.slice(1) : name;
}

/** Языки «Другого…»: всё, что знает Whisper, кроме русского и английского. */
const OTHER_CODES = LANGUAGES.map((l) => l.code).filter((code) => code !== 'ru' && code !== 'en');

// ─── Состояние и зависимости ───

/** Что записано, что показано (с учётом ожидания) и всё для действий. */
export function useSpeechChoice() {
  const { transcriptModelConfig, setTranscriptModelConfig, selectedLanguage, setSelectedLanguage } = useConfig();
  const pending = usePendingVariant();
  const manual = useManualPending();
  const current: Speech = { provider: transcriptModelConfig?.provider, model: transcriptModelConfig?.model, language: selectedLanguage };
  const shown = shownSpeech(current, pendingView(pending, manual));

  const deps = useMemo<ChoiceDeps>(
    () => ({
      readPending,
      chooseVariant,
      clearPending,
      pendingModel,
      setLanguage: setSelectedLanguage,
      applyEngine: async (target: SpeechTarget) => {
        await saveSpeechModel(target);
        setTranscriptModelConfig({ provider: target.provider as TranscriptModelProps['provider'], model: target.model, apiKey: null });
        setSelectedLanguage(target.language);
        clearPending();
      },
      check: checkSpeechModel,
      ensure: (spec) => void ensureSpeechModel(spec),
      cancel: cancelSpeechModel,
      showConflict: showConflictCard,
      log,
    }),
    [setSelectedLanguage, setTranscriptModelConfig],
  );
  return { current, shown, pending, manual, deps };
}

const UNFIT: Record<Unfit, StringKey> = {
  noEnglish: 'modelUnfitNoEnglish',
  onlyRussian: 'modelUnfitOnlyRussian',
  noLanguage: 'modelUnfitNoLanguage',
};
const CONFLICT: Record<Unfit, StringKey> = {
  noEnglish: 'conflictNoEnglish',
  onlyRussian: 'conflictOnlyRussian',
  noLanguage: 'conflictNoLanguage',
};

export const CONFLICT_CARD_ID = 'speech-conflict';

/** Карточка в углу (docs/ui/notifications.md, №23): одна, итог «Вернуть» заменяет её на месте. */
export function showConflictCard(card: ConflictCard) {
  switch (card.kind) {
    case 'reset':
      corner.show({
        id: CONFLICT_CARD_ID,
        view: {
          icon: 'info',
          title: t('conflictTitle'),
          hint: tf(CONFLICT[card.reason], { from: MODEL_NAME[card.from] }),
          action: { label: t('conflictUndo'), onClick: card.revert },
        },
      });
      return;
    case 'reverted':
      corner.show({ id: CONFLICT_CARD_ID, view: { icon: 'done', title: t('conflictRevertedTitle') } });
      return;
    case 'revert-failed':
      corner.show({
        id: CONFLICT_CARD_ID,
        timeout: null,
        view: { icon: 'problem', tone: 'error', role: 'alert', title: t('conflictRevertFailedTitle'), hint: card.error, hintTitle: card.error },
      });
  }
}

/** Только в разработке: карточка без смены языка для снимков. ?conflict=reset|reverted|revert-failed (язык: ?lang=…). */
export function previewConflictCard(): boolean {
  if (process.env.NODE_ENV !== 'development' || typeof window === 'undefined') return false;
  const kind = new URLSearchParams(window.location.search).get('conflict');
  if (kind === 'reset') {
    corner.hold('preview', true);
    showConflictCard({ kind: 'reset', from: 'parakeet', to: 'whisper-turbo', reason: 'noLanguage', revert: () => showConflictCard({ kind: 'reverted' }) });
  } else if (kind === 'reverted') showConflictCard({ kind: 'reverted' });
  else if (kind === 'revert-failed') showConflictCard({ kind: 'revert-failed', error: 'database is locked' });
  else return false;
  return true;
}

// ─── Пункт выбора ───

/** Пункт выбора: кружок, заголовок, строки под ним. Выбранный: чистая поверхность и рамка 2 px (foundations.md, «Выбранная карточка»). */
function Option({
  checked,
  disabled,
  onSelect,
  title,
  badge,
  children,
  compact,
  className,
}: {
  checked: boolean;
  disabled?: boolean;
  onSelect: () => void;
  title: ReactNode;
  badge?: ReactNode;
  children?: ReactNode;
  compact?: boolean;
  className?: string;
}) {
  const id = useId();
  return (
    <div
      role="radio"
      aria-checked={checked}
      aria-labelledby={`${id}-title`}
      aria-describedby={children ? `${id}-about` : undefined}
      aria-disabled={disabled || undefined}
      tabIndex={disabled ? -1 : 0}
      onClick={() => !disabled && !checked && onSelect()}
      onKeyDown={(e) => {
        if ((e.key === ' ' || e.key === 'Enter') && !disabled && !checked) {
          e.preventDefault();
          onSelect();
        }
      }}
      className={cn(
        'flex gap-3 rounded-nested border-2 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring',
        compact ? 'px-4 py-2.5' : 'px-4 py-3.5',
        checked ? 'border-[hsl(var(--primary-edge))] bg-card' : 'border-transparent bg-muted',
        !checked && !disabled && 'cursor-pointer hover:bg-input',
        disabled && 'cursor-default',
        className,
      )}
    >
      <span
        aria-hidden
        className={cn(
          'mt-0.5 grid size-5 shrink-0 place-items-center rounded-full border-2',
          checked ? 'border-[hsl(var(--primary-edge))]' : 'border-muted-foreground/40',
          disabled && 'opacity-50',
        )}
      >
        {checked && <span className="size-2.5 rounded-full bg-[hsl(var(--primary-edge))]" />}
      </span>
      <span className="min-w-0 flex-1">
        <span className={cn('flex flex-wrap items-center gap-x-2 gap-y-1', disabled && 'text-muted-foreground')}>
          <span id={`${id}-title`} className="text-[15px] font-medium leading-5">
            {title}
          </span>
          {badge && <span className="rounded-full bg-[hsl(var(--primary-edge)/0.16)] px-2 py-0.5 text-[12px] font-medium leading-4 text-primary-ink">{badge}</span>}
        </span>
        {children && (
          <span id={`${id}-about`} className="mt-1 block text-sm leading-5 text-muted-foreground">
            {children}
          </span>
        )}
      </span>
    </div>
  );
}

// ─── Язык встреч ───

const LANG_TITLE: Record<LangKind, StringKey> = { ru: 'langOptRu', en: 'langOptEn', 'ru-en': 'langOptRuEn', other: 'langOptOther' };
const LANG_HINT: Partial<Record<LangKind, StringKey>> = { ru: 'langOptRuHint', 'ru-en': 'langOptRuEnHint' };

/** Три языка без «Другого…»: первый запуск и «Распознать заново». */
export function LangOptions({ value, onChange, disabled, label }: { value: LangKind | null; onChange: (kind: Exclude<LangKind, 'other'>) => void; disabled?: boolean; label: string }) {
  useLang();
  return (
    <div role="radiogroup" aria-label={label} className="flex flex-col gap-1.5">
      {(['ru', 'en', 'ru-en'] as const).map((kind) => {
        const hint = LANG_HINT[kind];
        return (
          <Option key={kind} compact checked={value === kind} disabled={disabled} onSelect={() => onChange(kind)} title={t(LANG_TITLE[kind])}>
            {hint && t(hint)}
          </Option>
        );
      })}
    </div>
  );
}

export const MEETING_LANGUAGE_ID = 'meeting-language';

/** Язык встреч в «Общих»: один выбор; «Другой…» раскрывает список языков. */
export function MeetingLanguage() {
  useLang();
  const { current, shown, deps } = useSpeechChoice();
  const code = shown.language ?? 'auto';
  const kind = langKind(code);
  const choose = (next: string) => chooseLanguage(next, current, deps);
  return (
    <div id={MEETING_LANGUAGE_ID} role="radiogroup" aria-label={t('meetingLangsTitle')} className="flex flex-col gap-1.5">
      {(['ru', 'en', 'ru-en', 'other'] as const).map((k) => {
        const hint = LANG_HINT[k];
        return (
          <Option key={k} checked={kind === k} onSelect={() => choose(codeOfKind(k, code))} title={t(LANG_TITLE[k])}>
            {hint && t(hint)}
            {k === 'other' && kind === 'other' && (
              // Клик по списку не должен выбирать пункт заново
              <span className="mt-3 block max-w-[320px]" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
                <select className={SELECT} aria-label={t('langOptOtherSelect')} value={code} onChange={(e) => choose(e.target.value)}>
                  {!OTHER_CODES.includes(code) && <option value={code}>{languageName(code)}</option>}
                  {OTHER_CODES.map((c) => (
                    <option key={c} value={c}>
                      {languageName(c)}
                    </option>
                  ))}
                </select>
              </span>
            )}
          </Option>
        );
      })}
    </div>
  );
}

// ─── Модель распознавания ───

const ABOUT: Record<ModelId, [StringKey, StringKey, StringKey]> = {
  gigaam: ['modelGigaamWhat', 'modelGigaamWhen', 'modelGigaamCost'],
  'whisper-turbo': ['modelTurboWhat', 'modelTurboWhen', 'modelTurboCost'],
  parakeet: ['modelParakeetWhat', 'modelParakeetWhen', 'modelParakeetCost'],
  'whisper-large': ['modelLargeWhat', 'modelLargeWhen', 'modelLargeCost'],
  'whisper-medium': ['modelMediumWhat', 'modelMediumWhen', 'modelMediumCost'],
  'whisper-small': ['modelSmallWhat', 'modelSmallWhen', 'modelSmallCost'],
  'whisper-base': ['modelBaseWhat', 'modelBaseWhen', 'modelBaseCost'],
  'whisper-tiny': ['modelTinyWhat', 'modelTinyWhen', 'modelTinyCost'],
};

/** Модель «Авто» и почему: «GigaAM, на русской речи…». */
function whyLine(language: string): string {
  const kind = langKind(language);
  if (kind === 'ru') return t('modelWhyGigaam');
  if (kind === 'en') return t('modelWhyEn');
  if (kind === 'ru-en') return t('modelWhyRuEn');
  if (language === 'auto') return t('modelWhyAuto');
  if (language === 'auto-translate') return t('modelWhyTranslate');
  return tf('modelWhyOther', { name: languageName(language, false) });
}

/** Ход загрузки выбранной модели: качается, не скачалась, пропала. */
function DownloadStatus({ spec, waiting }: { spec: SpeechModelSpec; waiting: boolean }) {
  useLang();
  const { state, retry, checked, active } = useSpeechModel(spec);
  useEffect(() => {
    void checkSpeechModel(spec);
  }, [spec]);
  if (state.ready) return null;
  if (state.failed) {
    return (
      <span className="mt-2 flex flex-wrap items-center gap-3 text-foreground">
        <span>{waiting ? t('variantFailed') : t('rerecDownloadFailed')}</span>
        <Button variant="outline" size="sm" disabled={state.retrying} onClick={retry}>
          {state.retrying && <Spinner size={16} tone="inherit" />}
          {t('retry')}
        </Button>
      </span>
    );
  }
  if (waiting || active) return <span className="mt-1 block font-medium text-foreground">{tf('variantDownloading', { p: Math.round(state.percent) })}</span>;
  if (!checked) return null;
  // Записана, а модели нет (удалили, повреждена): запись идёт на запасной
  return (
    <span className="mt-2 flex flex-wrap items-center gap-3 text-foreground">
      <span>{t('variantMissing')}</span>
      <Button variant="outline" size="sm" onClick={() => void ensureSpeechModel(spec)}>
        {t('rerecDownload')}
      </Button>
    </span>
  );
}

/** Размер только у нескачанной модели, которая не качается. */
function DownloadSize({ spec }: { spec: SpeechModelSpec }) {
  useLang();
  const { state, checked, active } = useSpeechModel(spec);
  useEffect(() => {
    void checkSpeechModel(spec);
  }, [spec]);
  // Качается (её ждёт «Авто»): ход загрузки уже под выбранным пунктом, размер здесь лишний
  if (!checked || state.ready || active) return null;
  return <span className="block">{tf('modelDownload', { mb: spec.mb })}</span>;
}

/** Подтверждение удаления модели: размер, что будет, ошибка ядра в том же окне. */
function DeleteModelDialog({ id, spec, onClose }: { id: ModelId; spec: SpeechModelSpec; onClose: () => void }) {
  useLang();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      await deleteSpeechModel(spec);
      onClose();
    } catch (err) {
      // Ядро отказало: модель остаётся скачанной, причина в окне и в журнале
      log(`${spec.model}: не удалилась`, err);
      setError(String(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(v) => !v && !busy && onClose()}>
      <DialogContent>
        <DialogTitle>{tf('modelDeleteTitle', { name: MODEL_NAME[id] })}</DialogTitle>
        <DialogDescription>{tf('modelDeleteHint', { mb: spec.mb })}</DialogDescription>
        {error && (
          <p role="alert" className="text-sm font-medium text-foreground">
            {tf('modelDeleteFailed', { error })}
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" size="main" onClick={onClose} disabled={busy}>
            {t('cancel')}
          </Button>
          <Button variant="destructive" size="main" onClick={() => void confirm()} disabled={busy}>
            {busy ? <Spinner tone="inherit" /> : <Trash />}
            {t('delete')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ModelCard({
  id,
  selected,
  recommended,
  language,
  current,
  shown,
  waiting,
  recording,
  onSelect,
}: {
  id: ModelId;
  selected: boolean;
  recommended: boolean;
  language: string;
  current: Speech;
  shown: Speech;
  waiting: boolean;
  recording: boolean;
  onSelect: () => void;
}) {
  useLang();
  const reason = unfitReason(id, language);
  const spec = specOf(id, shown.provider, shown.model);
  const [what, when, cost] = ABOUT[id];
  const canDelete = !selected && deletable(id, spec, { current, shown, recording });
  const { state } = useSpeechModel(spec);
  useEffect(() => {
    if (canDelete) void checkSpeechModel(spec);
  }, [canDelete, spec]);
  const [confirming, setConfirming] = useState(false);
  const showDelete = canDelete && state.ready;
  return (
    // «Удалить» рядом с пунктом, а не внутри: кнопка в role="radio" была бы вложенным управлением
    <div className="relative">
      <Option
        checked={selected}
        disabled={Boolean(reason) && !selected}
        onSelect={onSelect}
        title={MODEL_NAME[id]}
        badge={recommended ? t('modelForYourLang') : undefined}
        className={showDelete ? 'pr-32' : undefined}
      >
        {reason && <span className="block font-medium text-foreground">{t(UNFIT[reason])}</span>}
        <span className="block">{t(what)}</span>
        <span className="block">{t(when)}</span>
        <span className="block">{t(cost)}</span>
        {!reason && !selected && <DownloadSize spec={spec} />}
        {selected && <DownloadStatus spec={spec} waiting={waiting} />}
      </Option>
      {showDelete && (
        <Button
          variant="ghost"
          size="sm"
          className="absolute right-2 top-2 hover:bg-input"
          aria-label={tf('modelDeleteLabel', { name: MODEL_NAME[id] })}
          onClick={() => setConfirming(true)}
        >
          <Trash />
          {t('delete')}
        </Button>
      )}
      {confirming && <DeleteModelDialog id={id} spec={spec} onClose={() => setConfirming(false)} />}
    </div>
  );
}

/** Модель распознавания: строка языка, «Авто», карточки, свёрнутое «Другие модели». */
export function ModelChoice({ onChangeLanguage }: { onChangeLanguage: () => void }) {
  useLang();
  const { isRecording } = useRecordingControls();
  const { current, shown, pending, manual, deps } = useSpeechChoice();
  const language = shown.language ?? 'auto';
  const choice = modelChoiceOf(shown.provider, shown.model, language);
  const auto = autoModelId(language);
  const waiting = Boolean(pending || manual);
  const [othersOpen, setOthersOpen] = useState(false);
  const inOthers = choice !== 'auto' && choice !== 'unknown' && OTHER_MODELS.includes(choice);
  const open = othersOpen || inOthers;

  const pick = (next: 'auto' | ModelId) => void chooseModel(next, current, deps).catch((error) => log('выбор модели не записался', error));
  const card = (id: ModelId) => (
    <ModelCard
      key={id}
      id={id}
      selected={choice === id}
      recommended={id === auto}
      language={language}
      current={current}
      shown={shown}
      waiting={waiting}
      recording={isRecording}
      onSelect={() => pick(id)}
    />
  );

  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-muted-foreground">
        {tf('modelLangLine', { name: languageName(language) })}
        {' · '}
        <button type="button" className="font-medium text-foreground underline decoration-foreground/30 underline-offset-4 hover:decoration-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" onClick={onChangeLanguage}>
          {t('modelLangChange')}
        </button>
      </p>
      <div role="radiogroup" aria-label={t('modelSection')} className="flex flex-col gap-1.5">
        <Option checked={choice === 'auto'} onSelect={() => pick('auto')} title={t('modelAuto')}>
          {/* Выбрано «Авто»: «Сейчас: …»; выбрана своя модель: что выбрало бы «Авто» */}
          <span className="block">{tf(choice === 'auto' ? 'modelNow' : 'modelWould', { why: whyLine(language) })}</span>
          {choice === 'auto' && <DownloadStatus spec={specOf(auto, shown.provider, shown.model)} waiting={waiting} />}
        </Option>
        {MAIN_MODELS.map(card)}
        {choice === 'unknown' && (
          <Option checked onSelect={() => undefined} title={tf('modelUnknown', { name: engineName(shown.provider, shown.model) })} />
        )}
        <button
          type="button"
          aria-expanded={open}
          disabled={inOthers}
          onClick={() => setOthersOpen((v) => !v)}
          className="mt-1 flex h-10 items-center gap-2 self-start rounded-full px-4 text-[15px] font-medium text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:hover:bg-transparent"
        >
          {t('modelOther')}
          <CaretDown weight="bold" aria-hidden className={cn('size-4 transition-transform', open && 'rotate-180')} />
        </button>
        {open && OTHER_MODELS.map(card)}
      </div>
      {isRecording && <p className="text-sm font-medium text-foreground">{t('speechNextMeeting')}</p>}
    </div>
  );
}
