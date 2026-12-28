'use client';

// Язык встреч и модель распознавания (решение владельца 04.12.2026, docs/ui/settings.md):
//  - MeetingLanguage: один выбор «Русский», «English», «Русский и английский», «Другой…» (Настройки →
//    Общие). LangOptions: те же три первых пункта на первом запуске и в «Распознать заново».
//  - ModelChoice: две карточки главных моделей, остальные в свёрнутом списке (Настройки → Распознавание), «Удалить» у скачанной ненужной. Правила: lib/speech-choice.ts,
//    исполнение: lib/speech-choice-app.ts.

import { useEffect, useId, useMemo, useState } from 'react';
import { CaretDown, Trash } from '@phosphor-icons/react';
import { useConfig } from '@/contexts/ConfigContext';
import type { TranscriptModelProps } from '@/types/settings';
import { LANGUAGES } from '@/constants/languages';
import { Button } from '@/shade/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from '@/shade/components/ui/dialog';
import { Spinner } from '@/shade/components/ui/spinner';
import { ChoiceCard, ChoiceRow, Row, Scale, Segmented, SelectField, SIDE_TEXT } from '@/shade/components/settings/kit';
import { Waveform } from '@/shade/components/icons';
import { corner } from '@/shade/lib/corner';
import { systemLanguageCode } from '@/shade/lib/system-language';
import { locale, useLang } from '@/shade/lib/lang';
import { useRecordingControls } from '@/shade/lib/recording-controls';
import {
  MAIN_MODELS,
  MODEL_SCALE,
  OTHER_MODELS,
  LANG_CAPTION,
  LANG_SEGMENT,
  LANG_KINDS,
  codeOfKind,
  deletable,
  langKind,
  modelIdOf,
  modelSide,
  othersOpen,
  prefersRussian,
  recommendedModelId,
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
import { SHADE_LINK } from '@/shade/lib/link';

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

/** Карточка в стопке (docs/ui/notifications.md, №23): одна, итог «Вернуть» заменяет её на месте. */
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

// ─── Язык встреч ───

const LANG_TITLE: Record<LangKind, StringKey> = { ru: 'langOptRu', en: 'langOptEn', 'ru-en': 'langOptRuEn', other: 'langOptOther' };

/**
 * Три языка без «Другого…»: первый запуск и «Распознать заново». Те же таблетки и та же подпись,
 * что в Настройках (MeetingLanguage), только «Русский и английский» полностью: строка здесь шире.
 * value null: записан другой язык, ни одна не выбрана.
 */
export function LangOptions({ value, onChange, disabled, label }: { value: LangKind | null; onChange: (kind: Exclude<LangKind, 'other'>) => void; disabled?: boolean; label: string }) {
  useLang();
  return (
    <>
      <Segmented
        label={label}
        value={value === 'other' ? null : value}
        options={(['ru', 'en', 'ru-en'] as const).map((kind) => ({ value: kind, label: t(LANG_TITLE[kind]) }))}
        onChange={onChange}
        disabled={disabled}
      />
      <p aria-live="polite" className="mt-2 text-pretty text-sm leading-5 text-muted-foreground">
        {value && value !== 'other' ? t(LANG_CAPTION[value]) : ' '}
      </p>
    </>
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

/** Описание модели; не умеет язык встреч - об этом до нажатия: GigaAM язык сменит, остальные нет. */
function aboutOf(id: ModelId, language: string, selected: boolean): StringKey {
  const reason = unfitReason(id, language);
  if (!reason) return ABOUT[id];
  return id === 'gigaam' && !selected ? 'modelGigaamSwitches' : UNFIT[reason];
}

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

/** Точность и скорость модели шкалами (MODEL_SCALE). */
function ModelFacts({ id }: { id: ModelId }) {
  const { accuracy, speed } = MODEL_SCALE[id];
  return (
    <span className="flex gap-5">
      <Scale label={t('modelAccuracy')} value={accuracy} spoken={tf('modelScale', { name: t('modelAccuracy'), n: accuracy })} />
      <Scale label={t('modelSpeed')} value={speed} spoken={tf('modelScale', { name: t('modelSpeed'), n: speed })} />
    </span>
  );
}

function ModelOption({
  id,
  card,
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
  /** Главная модель карточкой, остальные строкой. */
  card?: boolean;
  selected: boolean;
  recommended: ModelId;
  language: string;
  current: Speech;
  shown: Speech;
  waiting: boolean;
  recording: boolean;
  onSelect: () => void;
}) {
  useLang();
  const spec = specOf(id, shown.provider, shown.model);
  const canDelete = deletable(id, spec, { current, shown, recording, recommended });
  const { state, checked, active } = useSpeechModel(spec);
  useEffect(() => {
    void checkSpeechModel(spec);
  }, [spec]);
  const [confirming, setConfirming] = useState(false);
  const side = modelSide({ selected, checked, ready: state.ready, active, percent: state.percent, canDelete, mb: spec.mb });
  const view = {
    checked: selected,
    onSelect,
    title: MODEL_NAME[id],
    badge: recommended === id ? t('modelBadge') : undefined,
    about: t(aboutOf(id, language, selected)),
    status: selected ? <DownloadStatus spec={spec} waiting={waiting} /> : undefined,
    facts: <ModelFacts id={id} />,
    side: side.kind === 'none' ? undefined : <SideView side={side} name={MODEL_NAME[id]} onDelete={() => setConfirming(true)} />,
  };
  return (
    <>
      {card ? <ChoiceCard {...view} icon={<Waveform className="size-5" />} /> : <ChoiceRow {...view} />}
      {confirming && <DeleteModelDialog name={MODEL_NAME[id]} mb={spec.mb} onDelete={() => deleteSpeechModel(spec)} onClose={() => setConfirming(false)} />}
    </>
  );
}

/**
 * Модель распознавания: язык встреч строкой, под ним две главные модели карточками, та, что распознаёт,
 * выделена; остальные строками в свёрнутом «Другие модели». Нажали - выбрали, ничего не закрыто
 * (владелец 28.12.2026: переключатель «Выбирать модель автоматически» убран).
 */
export function ModelChoice({ onChangeLanguage }: { onChangeLanguage: () => void }) {
  const ui = useLang();
  const { isRecording } = useRecordingControls();
  const { current, shown, pending, manual, deps } = useSpeechChoice();
  const language = shown.language ?? 'auto';
  const selected = modelIdOf(shown.provider, shown.model);
  const recommended = recommendedModelId(language, prefersRussian(ui, systemLanguageCode()));
  const waiting = Boolean(pending || manual);
  const [toggled, setToggled] = useState<boolean | null>(null);
  const open = othersOpen(selected, toggled);
  const othersId = useId();

  const pick = (next: ModelId) => {
    // Выбрали из раскрытого списка главную карточку: список под рукой не захлопывается
    setToggled(open);
    void chooseModel(next, current, deps).catch((error) => log('выбор модели не записался', error));
  };

  const option = (id: ModelId, card?: boolean) => (
    <ModelOption
      key={id}
      id={id}
      card={card}
      selected={selected === id}
      recommended={recommended}
      language={language}
      current={current}
      shown={shown}
      waiting={waiting}
      recording={isRecording}
      onSelect={() => pick(id)}
    />
  );

  return (
    <>
      <p className="mb-3 text-sm leading-5 text-muted-foreground">
        {tf('modelForLang', { lang: languageName(language) })}
        {' · '}
        <button type="button" className={SHADE_LINK} onClick={onChangeLanguage}>
          {t('modelChangeLang')}
        </button>
      </p>
      <div role="radiogroup" aria-label={t('modelSection')}>
        {selected === null && (
          <div className="-mx-3 mb-2">
            <ChoiceRow checked onSelect={() => undefined} title={tf('modelUnknown', { name: engineName(shown.provider, shown.model) })} />
          </div>
        )}
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">{MAIN_MODELS.map((id) => option(id, true))}</div>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={othersId}
          onClick={() => setToggled(!open)}
          className="-ml-3 mt-3 inline-flex h-10 items-center gap-2 rounded-full px-3 text-[15px] font-medium transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {t('modelOthers')}
          <CaretDown weight="bold" className={cn('size-4 text-muted-foreground transition-transform', open && 'rotate-180')} aria-hidden />
        </button>
        <div id={othersId} hidden={!open}>
          {open && <div className="-mx-3 mt-1 flex flex-col">{OTHER_MODELS.map((id) => option(id))}</div>}
        </div>
      </div>
      {isRecording && <p className="py-2 text-sm font-medium text-foreground">{t('speechNextMeeting')}</p>}
    </>
  );
}
