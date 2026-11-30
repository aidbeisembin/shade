'use client';

// «Языки встреч» (Настройки → Распознавание, первый запуск, «Распознать заново»): отметки
// «Русский» и «English» вместо выбора варианта и движка. Вариант выводится из отметок по правилу
// (lib/speech-variant.ts): только русский: GigaAM; русский и английский: Whisper Turbo ru-en;
// только английский: Whisper Turbo en. Вариант с нескачанной моделью ждёт её (lib/speech-switch.ts):
// под строкой ход загрузки и «Повторить», распознаёт прежний движок.
// Движок не по правилу (выбран вручную в «Дополнительно», «Русский с английскими терминами» и
// другой язык, выбранные раньше) остаётся, пока человек не изменит отметки или не нажмёт
// «Выбирать по языкам». Другой язык речи выбирается в «Дополнительно» (OtherLangSelect).

import { useEffect } from 'react';
import { CheckIcon } from '@/shade/components/icons';
import { Button } from '@/shade/components/ui/button';
import { Spinner } from '@/shade/components/ui/spinner';
import { useConfig } from '@/contexts/ConfigContext';
import { LANGUAGES } from '@/constants/languages';
import { useLang } from '@/shade/lib/lang';
import { useRecordingControls } from '@/shade/lib/recording-controls';
import { checkSpeechModel, ensureSpeechModel, useSpeechModel } from '@/shade/lib/speech-model';
import { engineName } from '@/shade/lib/speech-names';
import { chooseVariant, usePendingVariant } from '@/shade/lib/speech-switch';
import {
  langsOfLanguage,
  langsOfVariant,
  modelOf,
  RU_EN_LANG,
  toggleLang,
  variantOf,
  variantOfLangs,
  type MeetingLangs,
  type SpeechVariant,
} from '@/shade/lib/speech-variant';
import { cn } from '@/shade/lib/utils';
import { t, tf, type StringKey } from '@/shade/strings';

export const SELECT =
  'h-12 w-full appearance-none rounded-full bg-muted px-5 text-[15px] text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50';

export const VARIANT_LABEL = {
  ru: 'variantRu',
  'ru-terms': 'variantRuTerms',
  'ru-en': 'variantRuEn',
  en: 'variantEn',
  other: 'variantOther',
} as const satisfies Record<SpeechVariant, StringKey>;
export const VARIANT_ABOUT = {
  ru: 'variantRuAbout',
  'ru-terms': 'variantRuTermsKept',
  'ru-en': 'variantRuEnAbout',
  en: 'variantEnAbout',
  other: 'variantOtherKept',
} as const satisfies Record<SpeechVariant, StringKey>;

/** Вариант по правилу отметок: только он считается выбором Shade, остальные сохранены от прежнего выбора. */
export function isRuleVariant(variant: SpeechVariant | null): boolean {
  return variant === 'ru' || variant === 'ru-en' || variant === 'en';
}

/** Текущий и показанный вариант: ожидающий выбор главнее сохранённого. */
function useVariant() {
  const { transcriptModelConfig, selectedLanguage } = useConfig();
  const pending = usePendingVariant();
  const current = variantOf(transcriptModelConfig?.provider, transcriptModelConfig?.model, selectedLanguage);
  return {
    current,
    pending: pending?.variant ?? null,
    pendingLanguage: pending?.language ?? null,
    shown: pending?.variant ?? current,
    provider: transcriptModelConfig?.provider,
    model: transcriptModelConfig?.model,
    language: selectedLanguage,
  };
}

/** Отметки «Русский» и «English». `value` null: ни одна не отмечена (другой язык речи). */
export function LangMarks({ value, onChange, disabled, label }: { value: MeetingLangs | null; onChange: (next: MeetingLangs) => void; disabled?: boolean; label: string }) {
  useLang();
  const langs = value ?? { ru: false, en: false };
  const mark = (lang: keyof MeetingLangs, text: string) => {
    const on = langs[lang];
    // Последнюю отметку снять нельзя: без языка движок не выбрать
    const last = on && !(lang === 'ru' ? langs.en : langs.ru);
    return (
      <button
        key={lang}
        type="button"
        role="checkbox"
        aria-checked={on}
        aria-disabled={disabled || last || undefined}
        disabled={disabled}
        onClick={() => {
          if (last) return;
          onChange(toggleLang(langs, lang));
        }}
        className={cn(
          // Рамка 2 px у всех (у неотмеченных прозрачная): при выборе размер не прыгает
          'flex h-12 flex-1 items-center justify-center gap-2 rounded-full border-2 px-4 text-[15px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50',
          on ? 'shade-chip-on border-primary text-foreground' : 'border-transparent bg-muted text-foreground hover:bg-input',
          last && 'cursor-default',
        )}
      >
        {on && <CheckIcon className="size-4 shrink-0" aria-hidden />}
        {text}
      </button>
    );
  };
  return (
    <div role="group" aria-label={label} className="flex w-full gap-2">
      {mark('ru', t('langMarkRu'))}
      {mark('en', t('langMarkEn'))}
    </div>
  );
}

/** Отметки показанного варианта; движок выбран вручную: по языку встреч. */
function shownLangs(v: ReturnType<typeof useVariant>): MeetingLangs | null {
  return v.shown ? langsOfVariant(v.shown) : langsOfLanguage(v.language);
}

export function LangsSelect() {
  useLang();
  const { setSelectedLanguage } = useConfig();
  const v = useVariant();
  const choose = (langs: MeetingLangs) => {
    const plan = chooseVariant(variantOfLangs(langs), { provider: v.provider, model: v.model, language: v.language });
    if (plan.kind === 'language') setSelectedLanguage(plan.language);
  };
  return <LangMarks value={shownLangs(v)} onChange={choose} label={t('meetingLangsTitle')} />;
}

/** «Выбирать по языкам»: у движка не по правилу применить правило к показанным отметкам. */
function ByRuleButton() {
  const { setSelectedLanguage } = useConfig();
  const v = useVariant();
  const langs = shownLangs(v);
  if (isRuleVariant(v.shown) || !langs) return null;
  return (
    <Button
      variant="outline"
      size="sm"
      className="mt-2"
      onClick={() => {
        const plan = chooseVariant(variantOfLangs(langs), { provider: v.provider, model: v.model, language: v.language });
        if (plan.kind === 'language') setSelectedLanguage(plan.language);
      }}
    >
      {t('langsByRule')}
    </Button>
  );
}

/** Подсказка строки: что за модель у варианта, ход её загрузки, запись идёт. */
export function VariantHint() {
  useLang();
  const { isRecording } = useRecordingControls();
  const v = useVariant();
  const spec = modelOf(v.shown ?? 'ru-terms', v.model);
  const { state, retry, checked, active } = useSpeechModel(spec);

  // Скачана ли модель показанного варианта (без загрузки)
  useEffect(() => {
    if (v.shown) void checkSpeechModel(modelOf(v.shown, v.model));
  }, [v.shown, v.model]);

  let status: React.ReactNode = null;
  if (v.shown && !state.ready) {
    if (state.failed) {
      status = (
        <span className="mt-2 flex flex-wrap items-center gap-3 text-foreground">
          <span>{v.pending ? t('variantFailed') : t('rerecDownloadFailed')}</span>
          <Button variant="outline" size="sm" disabled={state.retrying} onClick={retry}>
            {state.retrying && <Spinner size={16} tone="inherit" />}
            {t('retry')}
          </Button>
        </span>
      );
    } else if (v.pending || active) {
      status = <span className="mt-1 block font-medium text-foreground">{tf('variantDownloading', { p: Math.round(state.percent) })}</span>;
    } else if (checked) {
      // Вариант записан, а модели нет (удалили, повреждена): запись идёт на запасном движке
      status = (
        <span className="mt-2 flex flex-wrap items-center gap-3 text-foreground">
          <span>{t('variantMissing')}</span>
          <Button variant="outline" size="sm" onClick={() => void ensureSpeechModel(spec)}>
            {t('rerecDownload')}
          </Button>
        </span>
      );
    }
  }

  const about = v.shown
    ? tf(VARIANT_ABOUT[v.shown], { mb: spec.mb, name: otherName(v.pendingLanguage ?? v.language ?? 'auto') })
    : tf('variantManual', { name: engineName(v.provider, v.model) }) + '. ' + t('variantManualLangs');
  return (
    <>
      {about}
      {status}
      <ByRuleButton />
      {isRecording && <span className="mt-1 block font-medium text-foreground">{t('speechNextMeeting')}</span>}
    </>
  );
}

function otherName(code: string): string {
  if (code === 'auto') return t('speechLangAuto');
  if (code === 'auto-translate') return t('languageAutoTranslate');
  return LANGUAGES.find((l) => l.code === code)?.name ?? code;
}

const NONE = 'none';

/**
 * «Другой язык речи» в «Дополнительно»: Whisper Turbo с языком не из отметок («Определять сам»,
 * немецкий и т. д.). «Нет, по отметкам»: вариант по отметкам (по умолчанию для языка интерфейса,
 * если отметок не видно).
 */
export function OtherLangSelect() {
  useLang();
  const { setSelectedLanguage } = useConfig();
  const v = useVariant();
  const value = v.shown === 'other' ? (v.pendingLanguage ?? v.language ?? 'auto') : NONE;
  const choose = (code: string) => {
    const current = { provider: v.provider, model: v.model, language: v.language };
    if (code === NONE) {
      const langs = langsOfLanguage(v.language) ?? { ru: true, en: false };
      const plan = chooseVariant(variantOfLangs(langs), current);
      if (plan.kind === 'language') setSelectedLanguage(plan.language);
      return;
    }
    const plan = chooseVariant('other', current, code);
    if (plan.kind === 'language') setSelectedLanguage(plan.language);
  };
  return (
    <select className={SELECT} aria-label={t('otherLangTitle')} value={value} onChange={(e) => choose(e.target.value)}>
      <option value={NONE}>{t('otherLangNone')}</option>
      {LANGUAGES.filter((l) => l.code !== 'ru' && l.code !== 'en' && l.code !== RU_EN_LANG).map((l) => (
        <option key={l.code} value={l.code}>
          {otherName(l.code)}
        </option>
      ))}
    </select>
  );
}
