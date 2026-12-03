'use client';

// «Язык встреч» (Настройки → Распознавание): четыре варианта вместо выбора движка
// (lib/speech-variant.ts): «Русский» (GigaAM), «Русский с английскими терминами» (Whisper Turbo,
// язык ru), «Русский и английский» (Whisper Turbo, язык ru-en: ru или en для каждой фразы),
// «Английский и другие» (Whisper Turbo, язык из строки «Язык речи»).
// Вариант с нескачанной моделью ждёт её (lib/speech-switch.ts): под полем ход загрузки и
// «Повторить», распознаёт прежний движок. Модель, выбранная вручную в «Дополнительно»,
// показывается пунктом «Выбрано вручную: …».

import { useEffect } from 'react';
import { Button } from '@/shade/components/ui/button';
import { Spinner } from '@/shade/components/ui/spinner';
import { useConfig } from '@/contexts/ConfigContext';
import { LANGUAGES } from '@/constants/languages';
import { useLang } from '@/shade/lib/lang';
import { useRecordingControls } from '@/shade/lib/recording-controls';
import { checkSpeechModel, ensureSpeechModel, useSpeechModel } from '@/shade/lib/speech-model';
import { engineName } from '@/shade/lib/speech-names';
import { chooseVariant, usePendingVariant } from '@/shade/lib/speech-switch';
import { modelOf, SPEECH_VARIANTS, variantOf, type SpeechVariant } from '@/shade/lib/speech-variant';
import { t, tf, type StringKey } from '@/shade/strings';

export const SELECT =
  'h-12 w-full appearance-none rounded-full bg-muted px-5 text-[15px] text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50';

export const VARIANT_LABEL = { ru: 'variantRu', 'ru-terms': 'variantRuTerms', 'ru-en': 'variantRuEn', other: 'variantOther' } as const satisfies Record<SpeechVariant, StringKey>;
export const VARIANT_ABOUT = {
  ru: 'variantRuAbout',
  'ru-terms': 'variantRuTermsAbout',
  'ru-en': 'variantRuEnAbout',
  other: 'variantOtherAbout',
} as const satisfies Record<SpeechVariant, StringKey>;

const MANUAL = 'manual';

/** Текущий и показанный вариант: ожидающий выбор главнее сохранённого. */
function useVariant() {
  const { transcriptModelConfig, selectedLanguage } = useConfig();
  const pending = usePendingVariant();
  const current = variantOf(transcriptModelConfig?.provider, transcriptModelConfig?.model, selectedLanguage);
  return {
    current,
    pending: pending?.variant ?? null,
    shown: pending?.variant ?? current,
    provider: transcriptModelConfig?.provider,
    model: transcriptModelConfig?.model,
    language: selectedLanguage,
  };
}

export function VariantSelect() {
  useLang();
  const { setSelectedLanguage } = useConfig();
  const v = useVariant();
  const choose = (value: string) => {
    if (!SPEECH_VARIANTS.includes(value as SpeechVariant)) return;
    const plan = chooseVariant(value as SpeechVariant, { provider: v.provider, model: v.model, language: v.language });
    if (plan.kind === 'language') setSelectedLanguage(plan.language);
  };
  return (
    <select className={SELECT} aria-label={t('speechLangTitle')} value={v.shown ?? MANUAL} onChange={(e) => choose(e.target.value)}>
      {SPEECH_VARIANTS.map((variant) => (
        <option key={variant} value={variant}>
          {t(VARIANT_LABEL[variant])}
        </option>
      ))}
      {!v.shown && (
        <option value={MANUAL} disabled>
          {tf('variantManual', { name: engineName(v.provider, v.model) })}
        </option>
      )}
    </select>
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

  return (
    <>
      {v.shown ? tf(VARIANT_ABOUT[v.shown], { mb: spec.mb }) : t('variantManualAbout')}
      {status}
      {isRecording && <span className="mt-1 block font-medium text-foreground">{t('speechNextMeeting')}</span>}
    </>
  );
}

/** Показывать ли строку «Язык речи»: только у применённого варианта «Английский и другие». */
export function useOtherLangVisible(): boolean {
  const v = useVariant();
  return v.current === 'other' && !v.pending;
}

function otherName(code: string): string {
  if (code === 'auto-translate') return t('languageAutoTranslate');
  return LANGUAGES.find((l) => l.code === code)?.name ?? code;
}

/** «Язык речи» для «Английского и других»: English, «Определять сам» или выбранный раньше код. */
export function OtherLangSelect() {
  useLang();
  const { selectedLanguage, setSelectedLanguage } = useConfig();
  const current = selectedLanguage || 'auto';
  const known = current === 'en' || current === 'auto';
  return (
    <select className={SELECT} aria-label={t('variantOtherLangTitle')} value={current} onChange={(e) => setSelectedLanguage(e.target.value)}>
      <option value="en">{t('speechLangEn')}</option>
      <option value="auto">{t('speechLangAuto')}</option>
      {!known && <option value={current}>{otherName(current)}</option>}
    </select>
  );
}
