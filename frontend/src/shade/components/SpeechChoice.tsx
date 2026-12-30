'use client';

// Язык встреч и модель распознавания (решение владельца 04.12.2026, docs/ui/settings.md):
//  - MeetingLanguage: один выбор «Русский», «English», «Русский и английский», «Другой…» (Настройки →
//    Общие). LangOptions: те же три первых пункта на первом запуске и в «Распознать заново».
//  - ModelChoice: карточки главных моделей, остальные в свёрнутом списке (Настройки → Распознавание), «Удалить» у скачанной ненужной. Правила: lib/speech-choice.ts,
//    исполнение: lib/speech-choice-app.ts.

import { useEffect, useId, useMemo, useState, type ReactNode } from 'react';
import { CaretDown, DownloadSimple, Trash } from '@phosphor-icons/react';
import { useConfig } from '@/contexts/ConfigContext';
import type { TranscriptModelProps } from '@/types/settings';
import { LANGUAGES } from '@/constants/languages';
import { Button } from '@/shade/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from '@/shade/components/ui/dialog';
import { Spinner } from '@/shade/components/ui/spinner';
import { ChoiceCard, ChoiceRow, Row, Scale, Segmented, SelectField, SIDE_TEXT, StableText } from '@/shade/components/settings/kit';
import { ModelIcon } from '@/shade/components/ModelIcon';
import { GUARD_SPEC } from '@/shade/lib/english-heard';
import { modelSize } from '@/shade/lib/model-size';
import { typo } from '@/shade/lib/typograph';
import { corner } from '@/shade/lib/corner';
import { systemLanguageCode } from '@/shade/lib/system-language';
import { locale, useLang } from '@/shade/lib/lang';
import { useRecordingControls } from '@/shade/lib/recording-controls';
import {
  MODEL_SCALE,
  bestReason,
  LANG_CAPTION,
  LANG_SEGMENT,
  LANG_KINDS,
  codeOfKind,
  deletable,
  langKind,
  languageNow,
  modelFigures,
  modelIdOf,
  modelSide,
  othersOpen,
  planLanguage,
  prefersRussian,
  recommendedModelId,
  shownModels,
  shownSpeech,
  specOf,
  specOfPlan,
  unfitReason,
  type BestReason,
  type LangKind,
  type ModelId,
  type ModelSide,
  type Speech,
  type Unfit,
} from '@/shade/lib/speech-choice';
import { chooseLanguage, chooseLanguageOnly, chooseModel, pendingView, useManualPending, type ChoiceDeps, type ConflictCard } from '@/shade/lib/speech-choice-app';
import { cancelSpeechModel, checkSpeechModel, deleteSpeechModel, ensureSpeechModel, isDownloading, saveSpeechModel, useSpeechModel } from '@/shade/lib/speech-model';
import { engineName, MODEL_NAME } from '@/shade/lib/speech-names';
import { chooseVariant, clearPending, pendingModel, readPending, usePendingVariant } from '@/shade/lib/speech-switch';
import { wantsGuard, type SpeechModelSpec, type SpeechTarget } from '@/shade/lib/speech-variant';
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
  onlyRuEn: 'modelUnfitOnlyRuEn',
  noLanguage: 'modelUnfitNoLanguage',
};
const CONFLICT: Record<Unfit, StringKey> = {
  noEnglish: 'conflictNoEnglish',
  onlyRussian: 'conflictOnlyRussian',
  onlyRuEn: 'conflictOnlyRuEn',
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
  const [ask, setAsk] = useState<DownloadAsk | null>(null);
  // Язык тянет за собой модель (Русский → GigaAM, English → Whisper Turbo). Не скачана - спросить
  const choose = (next: string) => {
    const run = () => chooseLanguage(next, current, deps);
    const spec = specOfPlan(planLanguage(shown, next), current);
    if (!spec) return run();
    void needsDownload(spec).then((needed) => {
      const id = modelIdOf(spec.provider, spec.model);
      if (!needed || !id) return run();
      const keeps = languageNow(current, next);
      const now = currentName(current);
      setAsk({
        id,
        spec,
        why: keeps ? t(ABOUT[id]) : tf('modelAskNeeded', { current: now }),
        run,
        keep: keeps ? () => chooseLanguageOnly(next, deps) : undefined,
      });
    });
  };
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
      {ask && <DownloadModelDialog ask={ask} current={current} onClose={() => setAsk(null)} />}
    </>
  );
}

// ─── Модель распознавания ───

const ABOUT: Record<ModelId, StringKey> = {
  gigaam: 'modelGigaamAbout',
  'whisper-turbo': 'modelTurboAbout',
  tinyasr: 'modelTinyasrAbout',
  parakeet: 'modelParakeetAbout',
  'whisper-large': 'modelLargeAbout',
  'whisper-medium': 'modelMediumAbout',
  'whisper-small': 'modelSmallAbout',
  'whisper-base': 'modelBaseAbout',
  'whisper-tiny': 'modelTinyAbout',
};

/** Главные модели карточками: чья, одна строка «для чего», скорость. Числа: `modelFigures` (владелец 30.12.2026). */
const CARD: Partial<Record<ModelId, { by: StringKey; about: StringKey; speed: StringKey }>> = {
  gigaam: { by: 'modelBySber', about: 'modelGigaamFor', speed: 'modelSpeedHigh' },
  'whisper-turbo': { by: 'modelByOpenai', about: 'modelTurboFor', speed: 'modelSpeedThird' },
  tinyasr: { by: 'modelByTelegram', about: 'modelTinyasrFor', speed: 'modelSpeedHigh' },
};
const ERRORS_LABEL = { ru: 'modelErrorsRu', en: 'modelErrorsEn', 'ru-en': 'modelErrorsRuEn' } as const satisfies Record<string, StringKey>;

/** Строки карточки: одни и те же и в том же порядке у всех трёх. */
function cardRows(id: ModelId, language: string, recommended: ModelId): { label: string; value: string }[] {
  const figures = modelFigures(id, language, recommended);
  const info = CARD[id];
  if (!figures || !info) return [];
  const { errors, englishWords } = figures;
  return [
    ...(errors ? [{ label: t(ERRORS_LABEL[errors.kind]), value: errors.percent === null ? t('modelErrorsNone') : tf('modelPercent', { p: errors.percent }) }] : []),
    ...(englishWords ? [{ label: t('modelEnglishWords'), value: tf('modelEnglishWordsValue', { n: englishWords }) }] : []),
    { label: t('modelSpeed'), value: t(info.speed) },
  ];
}
const BEST: Record<BestReason, StringKey> = { ru: 'modelBestRu', 'mostly-ru': 'modelBestMostlyRu', en: 'modelBestEn', 'ru-en': 'modelBestRuEn', any: 'modelBestAny' };

/** Описание модели; не умеет язык встреч - об этом до нажатия: GigaAM язык сменит, остальные нет. */
function aboutOf(id: ModelId, language: string, selected: boolean): StringKey {
  const reason = unfitReason(id, language);
  if (!reason) return ABOUT[id];
  return id === 'gigaam' && !selected ? 'modelGigaamSwitches' : UNFIT[reason];
}

/** Что спросить перед загрузкой: какая модель, сколько займёт, что изменится. */
interface DownloadAsk {
  id: ModelId;
  spec: SpeechModelSpec;
  /** Первая строка окна: зачем эта модель. */
  why: string;
  run: () => void;
  /** Сменили язык, а нынешняя модель его понимает: «Оставить …» вместо «Отмена». */
  keep?: () => void;
}

/** Модель не скачана: спросить до загрузки (владелец 28.12.2026). */
function DownloadModelDialog({ ask, current, onClose }: { ask: DownloadAsk; current: Speech; onClose: () => void }) {
  useLang();
  // GigaAM и TinyASR тянут за собой Whisper tiny (определитель английского, SpeechKeeper): размер называем общий
  const guard = useSpeechModel(GUARD_SPEC);
  const language = ask.id === 'gigaam' ? 'ru' : current.language;
  const withGuard = wantsGuard(ask.spec.provider, ask.spec.model, language) && guard.checked && !guard.state.ready;
  useEffect(() => {
    void checkSpeechModel(GUARD_SPEC);
  }, []);
  const size = modelSize(ask.spec.mb + (withGuard ? GUARD_SPEC.mb : 0));
  const name = MODEL_NAME[ask.id];
  const now = currentName(current);
  const finish = (action?: () => void) => {
    action?.();
    onClose();
  };
  return (
    <Dialog open onOpenChange={(v) => !v && onClose()}>
      <DialogContent>
        <DialogTitle>{tf('modelAskTitle', { name })}</DialogTitle>
        <DialogDescription>{typo(ask.why)}</DialogDescription>
        <p className="mt-1 text-sm leading-5 text-foreground">
          {typo(current.provider === ask.spec.provider && current.model === ask.spec.model ? tf('modelAskSizeOnly', { size }) : tf('modelAskSize', { size, current: now }))}
          {withGuard && <span className="mt-1 block text-muted-foreground">{typo(t('modelAskGuard'))}</span>}
        </p>
        <DialogFooter>
          <Button variant="outline" size="main" onClick={() => finish(ask.keep)}>
            {ask.keep ? tf('modelAskKeep', { current: now }) : t('cancel')}
          </Button>
          <Button size="main" onClick={() => finish(ask.run)}>
            <DownloadSimple />
            {t('modelDownload')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Имя модели, что распознаёт сейчас. */
function currentName(current: Speech): string {
  const id = modelIdOf(current.provider, current.model);
  return id ? MODEL_NAME[id] : t('modelCurrentFallback');
}

/** Скачана ли модель: такая остаётся в списке, иначе её было бы не удалить. */
function useDownloaded(id: ModelId, shown: Speech): boolean {
  const spec = specOf(id, shown.provider, shown.model);
  const { state } = useSpeechModel(spec);
  useEffect(() => {
    void checkSpeechModel(spec);
  }, [spec]);
  return state.ready;
}

/** Нужна ли загрузка: модель не скачана и ещё не качается. */
async function needsDownload(spec: SpeechModelSpec): Promise<boolean> {
  return !(await checkSpeechModel(spec)) && !isDownloading(spec);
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
        <DialogDescription>{tf('modelDeleteHint', { size: modelSize(mb) })}</DialogDescription>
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

/** Справа одно: размер нескачанной, ход загрузки или «Удалить». */
function SideView({ side, name, compact, onDelete }: { side: ModelSide; name: string; /** На карточке «Удалить» одним значком: рядом размер. */ compact?: boolean; onDelete: () => void }) {
  if (side.kind === 'size') {
    const size = modelSize(side.mb);
    return (
      <span className={cn(SIDE_TEXT, 'inline-flex items-center gap-1.5 whitespace-nowrap text-muted-foreground')}>
        <DownloadSimple className="size-4" aria-hidden />
        <span aria-hidden>{size}</span>
        <span className="sr-only">{tf('modelDownloadLabel', { size })}</span>
      </span>
    );
  }
  if (side.kind === 'progress') return <span className={cn(SIDE_TEXT, 'font-medium text-foreground')}>{tf('modelPercent', { p: side.percent })}</span>;
  if (side.kind === 'delete') {
    return (
      <Button
        variant="ghost"
        size="sm"
        className={cn('hover:bg-input', compact && '-mr-2 ml-1 size-8 p-0 text-muted-foreground hover:text-foreground')}
        aria-label={tf('modelDeleteLabel', { name })}
        title={compact ? tf('modelDeleteLabel', { name }) : undefined}
        onClick={onDelete}
      >
        <Trash />
        {!compact && t('delete')}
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
  onDownload,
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
  /** Модель записана, а файла нет: спросить и скачать. */
  onDownload: (spec: SpeechModelSpec) => void;
}) {
  useLang();
  const spec = specOf(id, shown.provider, shown.model);
  const canDelete = deletable(id, spec, { current, shown, recording, recommended });
  const { state, checked, active, retry } = useSpeechModel(spec);
  useEffect(() => {
    void checkSpeechModel(spec);
  }, [spec]);
  const [confirming, setConfirming] = useState(false);
  const name = MODEL_NAME[id];
  const side = modelSide({ selected, checked, ready: state.ready, active, percent: state.percent, canDelete, mb: spec.mb });

  // Ход загрузки выбранной встаёт на место описания, а кнопка справа внизу: высота не меняется
  // На карточке про модель говорят плюсы и минусы, в описании одна строка или предупреждение о языке
  const info = card ? CARD[id] : undefined;
  const key = aboutOf(id, language, selected);
  const own = t(info?.about ?? ABOUT[id]);
  const about = key === ABOUT[id] ? own : t(info && key === 'modelGigaamSwitches' ? 'modelGigaamSwitchesShort' : key);
  const downloading = (p: number) => tf('variantDownloading', { p });
  const failed = waiting ? t('variantFailed') : t('rerecDownloadFailed');
  let status: string | null = null;
  let action: ReactNode = null;
  if (selected && !state.ready) {
    if (state.failed) {
      status = failed;
      action = (
        <Button variant="outline" size="sm" className={cn(card && 'ml-3 h-7 px-3 text-[13px]')} disabled={state.retrying} onClick={retry}>
          {state.retrying && <Spinner size={16} tone="inherit" />}
          {t('retry')}
        </Button>
      );
    } else if (waiting || active) status = downloading(Math.round(state.percent));
    else if (checked) {
      // Записана, а модели нет (удалили, повреждена): запись идёт на запасной
      status = t('variantMissing');
      action = (
        <Button variant="outline" size="sm" className={cn(card && 'ml-3 h-7 px-3 text-[13px]')} onClick={() => onDownload(spec)}>
          {t('modelDownload')}
        </Button>
      );
    }
  }
  // Карточка держит место под текст, который бывает при этом языке; ход загрузки длиннее, но виден редко
  const variants = info ? [about, own] : [about, own, downloading(100), failed, t('variantMissing'), ...(id === 'gigaam' ? [t('modelGigaamSwitches')] : [])];

  const view = {
    checked: selected,
    onSelect,
    icon: <ModelIcon id={id} />,
    title: name,
    badge: recommended === id ? t('modelBadge') : undefined,
    about: <StableText value={status ?? about} variants={variants} strong={status !== null} />,
  };
  const sideView = action ?? (side.kind === 'none' ? undefined : <SideView side={side} name={name} compact={Boolean(card)} onDelete={() => setConfirming(true)} />);
  return (
    <>
      {card ? (
        <ChoiceCard
          {...view}
          by={info && t(info.by)}
          rows={cardRows(id, language, recommended)}
          foot={{
            label: t(side.kind === 'progress' && !action ? 'modelLoading' : 'modelSizeLabel'),
            // У нескачанной размер уже внутри SideView, при загрузке его место занимают проценты
            value: side.kind === 'size' || side.kind === 'progress' ? sideView : <>{modelSize(spec.mb)}{sideView}</>,
          }}
        />
      ) : (
        <ChoiceRow {...view} facts={<ModelFacts id={id} />} side={sideView} />
      )}
      {confirming && <DeleteModelDialog name={name} mb={spec.mb} onDelete={() => deleteSpeechModel(spec)} onClose={() => setConfirming(false)} />}
    </>
  );
}

/**
 * Модель распознавания: язык встреч строкой, под ним главные модели карточками, та, что распознаёт,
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
  const parakeet = useDownloaded('parakeet', shown);
  const tiny = useDownloaded('whisper-tiny', shown) && !wantsGuard(current.provider, current.model, current.language);
  const { main, others } = shownModels(language, selected, [...(parakeet ? (['parakeet'] as const) : []), ...(tiny ? (['whisper-tiny'] as const) : [])]);
  const othersId = useId();
  const [ask, setAsk] = useState<DownloadAsk | null>(null);

  const pick = (next: ModelId) => {
    // Выбрали из раскрытого списка главную карточку: список под рукой не захлопывается
    setToggled(open);
    const run = () => void chooseModel(next, current, deps).catch((error) => log('выбор модели не записался', error));
    const spec = specOf(next, shown.provider, shown.model);
    void needsDownload(spec).then((needed) => (needed ? setAsk({ id: next, spec, why: t(aboutOf(next, language, false)), run }) : run()));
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
      onDownload={(spec) => setAsk({ id, spec, why: t(ABOUT[id]), run: () => void ensureSpeechModel(spec) })}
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
      <p className="mb-3 text-pretty text-[15px] leading-6">{typo(t(BEST[bestReason(language, recommended)]))}</p>
      <div role="radiogroup" aria-label={t('modelSection')}>
        {selected === null && (
          <div className="-mx-3 mb-2">
            <ChoiceRow checked onSelect={() => undefined} title={tf('modelUnknown', { name: engineName(shown.provider, shown.model) })} />
          </div>
        )}
        {/* Все в один ряд (владелец 30.12.2026); окно узкое - столбиком, без одинокой карточки во всю ширину */}
        <div
          className={cn(
            'grid grid-cols-1 gap-2',
            main.length === 3 ? 'min-[1000px]:grid-cols-3' : 'min-[820px]:grid-cols-2',
          )}
        >
          {main.map((id) => option(id, true))}
        </div>
        {modelFigures('whisper-turbo', language, recommended)?.errors && <p className="mt-2 text-pretty text-[13px] leading-[18px] text-muted-foreground">{typo(t('modelFiguresNote'))}</p>}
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
          {open && <div className="mt-1 flex flex-col gap-1">{others.map((id) => option(id))}</div>}
        </div>
      </div>
      {ask && <DownloadModelDialog ask={ask} current={current} onClose={() => setAsk(null)} />}
      {isRecording && <p className="py-2 text-sm font-medium text-foreground">{t('speechNextMeeting')}</p>}
    </>
  );
}
