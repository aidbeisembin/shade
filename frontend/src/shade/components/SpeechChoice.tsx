'use client';

// Язык встреч и модель распознавания (решение владельца 04.12.2026, docs/ui/settings.md):
//  - MeetingLanguage: один выбор «Русский», «English», «Русский и английский», «Другой…» (Настройки →
//    Общие). LangOptions: те же три первых пункта на первом запуске и в «Распознать заново».
//  - ModelChoice: «Авто» и карточки моделей (Настройки → Распознавание), «Удалить» у скачанной ненужной. Правила: lib/speech-choice.ts,
//    исполнение: lib/speech-choice-app.ts.

import { useEffect, useId, useMemo, useState, type ReactNode } from 'react';
import { Trash } from '@phosphor-icons/react';
import { useConfig } from '@/contexts/ConfigContext';
import type { TranscriptModelProps } from '@/components/TranscriptSettings';
import { LANGUAGES } from '@/constants/languages';
import { Button } from '@/shade/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from '@/shade/components/ui/dialog';
import { Spinner } from '@/shade/components/ui/spinner';
import { Switch } from '@/shade/components/ui/switch';
import { ChoiceRow, Row, Segmented, SelectField, SIDE_TEXT } from '@/shade/components/settings/kit';
import { corner } from '@/shade/lib/corner';
import { locale, useLang } from '@/shade/lib/lang';
import { useRecordingControls } from '@/shade/lib/recording-controls';
import {
  ALL_MODELS,
  LANG_CAPTION,
  LANG_SEGMENT,
  LANG_KINDS,
  autoModelId,
  autoSwitch,
  codeOfKind,
  deletable,
  langKind,
  modelChoiceOf,
  modelSide,
  onAutoToggle,
  shownSpeech,
  specOf,
  unfitReason,
  type LangKind,
  type ModelId,
  type ModelSide,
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


/** Язык встреч в «Общих»: одна строка, таблетки «Русский», «English», «Оба», «Другой…»; у «Другого…» строка со списком языков. */
export function MeetingLanguage() {
  useLang();
  const { current, shown, deps } = useSpeechChoice();
  const code = shown.language ?? 'auto';
  const kind = langKind(code);
  const choose = (next: string) => chooseLanguage(next, current, deps);
  return (
    <>
      <Row title={t('meetingLangsTitle')} hint={t(LANG_CAPTION[kind])} hintLive wide>
        <Segmented
          id={MEETING_LANGUAGE_ID}
          label={t('meetingLangsTitle')}
          value={kind}
          options={LANG_KINDS.map((k) => ({ value: k, label: t(LANG_SEGMENT[k]) }))}
          onChange={(k) => choose(codeOfKind(k, code))}
        />
      </Row>
      {kind === 'other' && (
        <Row title={t('langOptOtherSelect')}>
          <SelectField aria-label={t('langOptOtherSelect')} value={code} onChange={(e) => choose(e.target.value)}>
            {!OTHER_CODES.includes(code) && <option value={code}>{languageName(code)}</option>}
            {OTHER_CODES.map((c) => (
              <option key={c} value={c}>
                {languageName(c)}
              </option>
            ))}
          </SelectField>
        </Row>
      )}
    </>
  );
}

// ─── Модель распознавания ───

const ABOUT: Record<ModelId, StringKey> = {
  gigaam: 'modelGigaamAbout',
  'whisper-turbo': 'modelTurboAbout',
  parakeet: 'modelParakeetAbout',
  'whisper-large': 'modelLargeAbout',
  'whisper-medium': 'modelMediumAbout',
  'whisper-small': 'modelSmallAbout',
  'whisper-base': 'modelBaseAbout',
  'whisper-tiny': 'modelTinyAbout',
};

/** Ход загрузки выбранной модели под её описанием: качается, не скачалась, пропала. */
function DownloadStatus({ spec, waiting }: { spec: SpeechModelSpec; waiting: boolean }) {
  useLang();
  const { state, retry, checked, active } = useSpeechModel(spec);
  useEffect(() => {
    void checkSpeechModel(spec);
  }, [spec]);
  if (state.ready) return null;
  if (state.failed) {
    return (
      <span className="mt-2 flex flex-wrap items-center gap-3 text-sm text-foreground">
        <span>{waiting ? t('variantFailed') : t('rerecDownloadFailed')}</span>
        <Button variant="outline" size="sm" disabled={state.retrying} onClick={retry}>
          {state.retrying && <Spinner size={16} tone="inherit" />}
          {t('retry')}
        </Button>
      </span>
    );
  }
  if (waiting || active) return <span className="mt-1 block text-sm font-medium text-foreground">{tf('variantDownloading', { p: Math.round(state.percent) })}</span>;
  if (!checked) return null;
  // Записана, а модели нет (удалили, повреждена): запись идёт на запасной
  return (
    <span className="mt-2 flex flex-wrap items-center gap-3 text-sm text-foreground">
      <span>{t('variantMissing')}</span>
      <Button variant="outline" size="sm" onClick={() => void ensureSpeechModel(spec)}>
        {t('rerecDownload')}
      </Button>
    </span>
  );
}

/** Подтверждение удаления модели: размер, что будет, ошибка ядра в том же окне. */
export function DeleteModelDialog({ name, mb, onDelete, onClose }: { name: string; mb: number; onDelete: () => Promise<void>; onClose: () => void }) {
  useLang();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      await onDelete();
      onClose();
    } catch (err) {
      // Ядро отказало: модель остаётся скачанной, причина в окне и в журнале
      log(`${name}: не удалилась`, err);
      setError(String(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(v) => !v && !busy && onClose()}>
      <DialogContent>
        <DialogTitle>{tf('modelDeleteTitle', { name })}</DialogTitle>
        <DialogDescription>{tf('modelDeleteHint', { mb })}</DialogDescription>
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

/** Правая часть строки: размер, ход загрузки или «Удалить». */
function SideView({ side, name, onDelete }: { side: ModelSide; name: string; onDelete: () => void }) {
  if (side.kind === 'size') return <span className={cn(SIDE_TEXT, 'text-muted-foreground')}>{tf('modelSizeMb', { mb: side.mb })}</span>;
  if (side.kind === 'progress') return <span className={cn(SIDE_TEXT, 'font-medium text-foreground')}>{tf('modelPercent', { p: side.percent })}</span>;
  if (side.kind === 'delete') {
    return (
      <Button variant="ghost" size="sm" className="hover:bg-input" aria-label={tf('modelDeleteLabel', { name })} onClick={onDelete}>
        <Trash />
        {t('delete')}
      </Button>
    );
  }
  return null;
}

function ModelRow({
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
  const canDelete = deletable(id, spec, { current, shown, recording });
  const { state, checked, active } = useSpeechModel(spec);
  useEffect(() => {
    void checkSpeechModel(spec);
  }, [spec]);
  const [confirming, setConfirming] = useState(false);
  const side = modelSide({ selected, unfit: Boolean(reason), checked, ready: state.ready, active, percent: state.percent, canDelete, mb: spec.mb });
  return (
    <>
      <ChoiceRow
        checked={selected}
        disabled={Boolean(reason) && !selected}
        onSelect={onSelect}
        title={MODEL_NAME[id]}
        badge={recommended ? t('modelBadge') : undefined}
        about={reason ? t(UNFIT[reason]) : t(ABOUT[id])}
        status={selected ? <DownloadStatus spec={spec} waiting={waiting} /> : undefined}
        side={<SideView side={side} name={MODEL_NAME[id]} onDelete={() => setConfirming(true)} />}
      />
      {confirming && <DeleteModelDialog name={MODEL_NAME[id]} mb={spec.mb} onDelete={() => deleteSpeechModel(spec)} onClose={() => setConfirming(false)} />}
    </>
  );
}

/**
 * Модель распознавания: переключатель «Выбирать модель автоматически» и «Сейчас: …»; список моделей
 * строками только при выключенном переключателе (решение владельца 04.12.2026).
 */
export function ModelChoice({ onChangeLanguage }: { onChangeLanguage: () => void }) {
  useLang();
  const { isRecording } = useRecordingControls();
  const { current, shown, pending, manual, deps } = useSpeechChoice();
  const language = shown.language ?? 'auto';
  const choice = modelChoiceOf(shown.provider, shown.model, language);
  const auto = autoModelId(language);
  const waiting = Boolean(pending || manual);
  const [listOpen, setListOpen] = useState(false);
  const { on, listVisible } = autoSwitch(choice, listOpen);
  const nowName = choice === 'unknown' ? engineName(shown.provider, shown.model) : MODEL_NAME[choice === 'auto' ? auto : choice];

  const pick = (next: 'auto' | ModelId) => void chooseModel(next, current, deps).catch((error) => log('выбор модели не записался', error));
  const toggle = (next: boolean) => {
    const plan = onAutoToggle(next, choice);
    setListOpen(plan.listOpen);
    if (plan.chooseAuto) pick('auto');
  };

  return (
    <>
      <Row
        title={t('modelAutoRow')}
        hint={
          <>
            <p>
              {tf('modelNowName', { name: nowName })}
              {' · '}
              <button type="button" className="font-medium text-foreground underline decoration-foreground/30 underline-offset-4 hover:decoration-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" onClick={onChangeLanguage}>
                {t('modelChangeLang')}
              </button>
            </p>
            {on && <DownloadStatus spec={specOf(auto, shown.provider, shown.model)} waiting={waiting} />}
          </>
        }
      >
        <Switch checked={on} onCheckedChange={toggle} aria-label={t('modelAutoRow')} />
      </Row>
      {listVisible && (
        <div role="radiogroup" aria-label={t('modelSection')} className="-mx-3 flex flex-col">
          {choice === 'unknown' && <ChoiceRow checked onSelect={() => undefined} title={tf('modelUnknown', { name: nowName })} />}
          {ALL_MODELS.map((id) => (
            <ModelRow
              key={id}
              id={id}
              selected={choice === id || (choice === 'auto' && id === auto)}
              recommended={id === auto}
              language={language}
              current={current}
              shown={shown}
              waiting={waiting}
              recording={isRecording}
              onSelect={() => pick(id)}
            />
          ))}
        </div>
      )}
      {isRecording && <p className="py-2 text-sm font-medium text-foreground">{t('speechNextMeeting')}</p>}
    </>
  );
}
