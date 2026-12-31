// Окно «Импорт аудио» в стиле Shade (бенто). Логика целиком из оригинала: хуки
// useImportAudio (выбор и проверка файла, импорт, ход, отмена) и
// useTranscriptionModels (модели распознавания).
// Здесь только вид: плитка файла, поля, ход импорта полосой, тексты по-русски.
// Подключается в app/layout.tsx.
'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { useRouter } from 'next/navigation';
import { FileAudio, Warning } from '@phosphor-icons/react';
import { ShadeIcons } from '@/shade/components/ShadeIcons';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from '@/shade/components/ui/dialog';
import { Button } from '@/shade/components/ui/button';
import { Input } from '@/shade/components/ui/input';
import { ImportIcon } from '@/shade/components/ImportIcon';
import { Spinner } from '@/shade/components/ui/spinner';
import { shadeToast } from '@/shade/lib/toasts';
import { formatDuration, formatFileSize } from '@/shade/lib/format';
import { cn } from '@/shade/lib/utils';
import { t, tf, tp } from '@/shade/strings';
import { useConfig } from '@/contexts/ConfigContext';
import { useSidebar } from '@/components/Sidebar/SidebarProvider';
import { useImportAudio, type ImportResult } from '@/hooks/useImportAudio';
import { useTranscriptionModels, type ModelOption } from '@/hooks/useTranscriptionModels';
import { LANGUAGES } from '@/constants/languages';
import { isTinyasr, RU_EN_LANG } from '@/shade/lib/speech-variant';
import { engineName } from '@/shade/lib/speech-names';
import { useLang } from '@/shade/lib/lang';
import { ArrowClockwise } from '@/shade/components/icons';

export const FORMATS = 'MP4, WAV, MP3, FLAC, OGG, MKV, WebM, WMA';

/** Модель в списке импорта: модели оригинального хука, GigaAM и TinyASR (их хук оригинала не знает). */
type ImportModel = Omit<ModelOption, 'provider'> & { provider: ModelOption['provider'] | 'gigaam' };

function modelLabel(m: ImportModel): string {
  const engine = m.provider === 'whisper' ? 'Whisper' : engineName(m.provider, m.name);
  return `${engine} · ${m.name} · ${tf('sizeMb', { n: Math.round(m.size_mb) })}`;
}

/** Скачанные GigaAM и TinyASR (команды ядра *_get_available_models); нет или ошибка: без них. */
async function fetchGigaam(): Promise<ImportModel[]> {
  const downloaded = async (command: string) => {
    try {
      const list = await invoke<{ name: string; size_mb: number; status: unknown }[]>(command);
      return list
        .filter((m) => m.status === 'Available')
        .map((m) => ({ provider: 'gigaam' as const, name: m.name, displayName: `${engineName('gigaam', m.name)}: ${m.name}`, size_mb: m.size_mb }));
    } catch {
      return [];
    }
  };
  return (await Promise.all([downloaded('gigaam_get_available_models'), downloaded('tinyasr_get_available_models')])).flat();
}

/** Поле-список в стиле Shade: колодец со скруглением плитки, как поле поиска. */
function Field({ label, children, hint }: { label: string; children: React.ReactNode; hint?: string }) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-sm font-medium">{label}</span>
      {children}
      {hint && <span className="mt-1.5 block text-xs text-muted-foreground">{hint}</span>}
    </label>
  );
}

const SELECT =
  'h-12 w-full appearance-none rounded-full bg-muted px-5 text-[15px] text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50';

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  preselectedFile?: string | null;
}

export function ImportDialog({ open, onOpenChange, preselectedFile }: Props) {
  useLang();
  const router = useRouter();
  const { refetchMeetings } = useSidebar();
  const { selectedLanguage, transcriptModelConfig } = useConfig();
  const [title, setTitle] = useState('');
  const [titleTouched, setTitleTouched] = useState(false);
  const [lang, setLang] = useState(selectedLanguage || 'auto');
  const prevOpen = useRef(false);

  const {
    availableModels: legacyModels,
    selectedModelKey,
    setSelectedModelKey,
    loadingModels,
    fetchModels,
    resetSelection,
  } = useTranscriptionModels(transcriptModelConfig);
  // GigaAM первой в списке и по умолчанию, если распознаёт она (вариант «Русский»)
  const [gigaamModels, setGigaamModels] = useState<ImportModel[]>([]);
  const availableModels = useMemo((): ImportModel[] => [...gigaamModels, ...legacyModels], [gigaamModels, legacyModels]);

  const onComplete = useCallback(
    (result: ImportResult) => {
      shadeToast.success(t('importDone'), {
        description: tp('repliesCount', result.segments_count),
      });
      void refetchMeetings();
      onOpenChange(false);
      router.push(`/meeting-details?id=${encodeURIComponent(result.meeting_id)}`);
    },
    [refetchMeetings, onOpenChange, router],
  );
  const onError = useCallback((message: string) => shadeToast.error(t('importFailed'), { description: message }), []);

  const { status, fileInfo, progress, error, isProcessing, selectFile, validateFile, startImport, cancelImport, reset } = useImportAudio({
    onComplete,
    onError,
  });

  const lastFile = useRef<string | null>(null);
  // Как в оригинале: сброс только при открытии окна, не при смене настроек
  useEffect(() => {
    const was = prevOpen.current;
    prevOpen.current = open;
    const dropped = preselectedFile && preselectedFile !== lastFile.current ? preselectedFile : null;
    lastFile.current = open ? (preselectedFile ?? null) : null;
    // Файл перетащили в уже открытое окно: берём его вместо прежнего (раньше ничего не происходило)
    if (open && was && dropped && !isProcessing) {
      void validateFile(dropped).then((info) => {
        if (!info) return;
        setTitle(info.filename);
        setTitleTouched(false);
      });
    }
    if (!open || was) return;
    reset();
    resetSelection();
    setTitle('');
    setTitleTouched(false);
    setLang(selectedLanguage || 'auto');
    if (preselectedFile) void validateFile(preselectedFile).then((info) => info && setTitle(info.filename));
    void fetchModels();
    void fetchGigaam().then((list) => {
      setGigaamModels(list);
      const configured = transcriptModelConfig?.provider as string | undefined;
      const match = list.find((m) => m.name === transcriptModelConfig?.model);
      if (configured === 'gigaam' && match) setSelectedModelKey(`gigaam:${match.name}`);
    });
    // transcriptModelConfig читается в момент открытия, как в оригинале
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, preselectedFile, selectedLanguage, reset, resetSelection, validateFile, fetchModels]);

  useEffect(() => {
    if (fileInfo && !title && !titleTouched) setTitle(fileInfo.filename);
  }, [fileInfo, title, titleTouched]);

  const model = useMemo((): ImportModel | undefined => {
    const i = selectedModelKey?.indexOf(':') ?? -1;
    if (!selectedModelKey || i < 0) return undefined;
    return availableModels.find((m) => m.provider === selectedModelKey.slice(0, i) && m.name === selectedModelKey.slice(i + 1));
  }, [selectedModelKey, availableModels]);
  const parakeet = model?.provider === 'parakeet';
  const light = isTinyasr(model?.provider, model?.name);
  const gigaam = model?.provider === 'gigaam' && !light;
  useEffect(() => {
    if (parakeet && lang !== 'auto') setLang('auto');
    // GigaAM распознаёт только русский: язык фиксирован
    if (gigaam && lang !== 'ru') setLang('ru');
    // TinyASR: русский, английский или оба
    if (light && lang !== 'ru' && lang !== 'en' && lang !== RU_EN_LANG) setLang(RU_EN_LANG);
  }, [parakeet, gigaam, light, lang]);

  const choose = async () => {
    const info = await selectFile();
    if (info) {
      setTitle(info.filename);
      setTitleTouched(false);
    }
  };

  const start = async () => {
    if (!fileInfo) return;
    await startImport(fileInfo.path, title.trim() || fileInfo.filename, parakeet || lang === 'auto' ? null : lang, model?.name ?? null, model?.provider ?? null);
  };

  const cancel = async () => {
    if (isProcessing) {
      await cancelImport();
      shadeToast.message(t('importCancelled'));
    }
    onOpenChange(false);
  };

  // Во время импорта окно не закрывается случайно (Esc, клик мимо)
  const guard = (e: Event) => isProcessing && e.preventDefault();

  const heading = isProcessing ? t('importRunning') : error ? t('importFailed') : t('importAudio');
  const description = isProcessing ? progress?.message || t('importRunningHint') : error ? t('importFailedHint') : t('importHint');

  // Окно смонтировано в layout.tsx вне ShadeIcons (ConditionalImportDialog): своя обёртка, иначе
  // знаки без явного weight рисуются контуром
  return (
    <ShadeIcons>
    <Dialog open={open} onOpenChange={(v) => (!v && isProcessing ? undefined : onOpenChange(v))}>
      <DialogContent className="max-w-lg" onEscapeKeyDown={guard} onInteractOutside={guard}>
        <DialogTitle>{heading}</DialogTitle>
        <DialogDescription>{description}</DialogDescription>

        <div className="mt-5 space-y-4">
          {!isProcessing && !error && !fileInfo && (
            // Плитка выбора файла: вся плитка кнопка
            <button
              type="button"
              onClick={() => void choose()}
              disabled={status === 'validating'}
              className="shade-drop flex w-full flex-col items-center gap-3 rounded-nested px-6 py-8 text-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
            >
              <span className="flex size-12 items-center justify-center rounded-full bg-primary/15 text-primary-ink" aria-hidden>
                {status === 'validating' ? <Spinner /> : <ImportIcon className="size-5" />}
              </span>
              <span>
                <span className="block text-[15px] font-semibold">{status === 'validating' ? t('importChecking') : t('importChoose')}</span>
                {status !== 'validating' && <span className="mt-0.5 block text-sm text-muted-foreground">{t('importChooseHint')}</span>}
              </span>
              <span className="text-xs text-muted-foreground">{FORMATS}</span>
            </button>
          )}

          {!isProcessing && !error && fileInfo && (
            <>
              <div className="flex items-center gap-3 rounded-nested bg-muted p-3">
                <span className="flex size-11 shrink-0 items-center justify-center rounded-nested bg-primary/15 text-primary-ink" aria-hidden>
                  <FileAudio className="size-5" />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[15px] font-medium" title={fileInfo.filename}>
                    {fileInfo.filename}
                  </p>
                  <p className="tabular mt-0.5 text-sm text-muted-foreground">
                    {[formatDuration(fileInfo.duration_seconds), formatFileSize(fileInfo.size_bytes), fileInfo.format?.toUpperCase()].filter(Boolean).join(' · ')}
                  </p>
                </div>
                <Button variant="ghost" className="h-10 shrink-0 px-4 text-muted-foreground" onClick={() => void choose()}>
                  {t('importOtherFile')}
                </Button>
              </div>

              <Field label={t('importTitle')}>
                <Input
                  value={title}
                  onChange={(e) => {
                    setTitle(e.target.value);
                    setTitleTouched(true);
                  }}
                  placeholder={fileInfo.filename}
                  className="bg-muted"
                />
              </Field>

              <div className="grid gap-4 sm:grid-cols-2">
                <Field
                  label={t('recognitionLanguage')}
                  hint={parakeet ? t('importParakeetLanguage') : gigaam ? t('importGigaamLanguage') : undefined}
                >
                  <select className={SELECT} value={lang} onChange={(e) => setLang(e.target.value)} disabled={parakeet || gigaam}>
                    {/* «Русский и английский»: ru или en для каждой фразы (ядро, Whisper и TinyASR) */}
                    <option value={RU_EN_LANG}>{t('variantRuEn')}</option>
                    {LANGUAGES.filter((l) => !light || l.code === 'ru' || l.code === 'en').map((l) => (
                      <option key={l.code} value={l.code}>
                        {l.code === 'auto' ? t('languageAuto') : l.code === 'auto-translate' ? t('languageAutoTranslate') : l.name}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label={t('recognitionModel')}>
                  <select
                    className={SELECT}
                    value={selectedModelKey ?? ''}
                    onChange={(e) => setSelectedModelKey(e.target.value)}
                    disabled={loadingModels || availableModels.length === 0}
                  >
                    {availableModels.length === 0 && <option value="">{loadingModels ? t('loading') : t('importNoModels')}</option>}
                    {availableModels.map((m) => (
                      <option key={`${m.provider}:${m.name}`} value={`${m.provider}:${m.name}`}>
                        {modelLabel(m)}
                      </option>
                    ))}
                  </select>
                </Field>
              </div>
            </>
          )}

          {isProcessing && (
            <div className="rounded-nested bg-muted p-4" role="status" aria-live="polite">
              <div className="flex items-baseline justify-between gap-3 text-sm">
                <span className="font-medium">{progress?.stage || t('importRunning')}</span>
                <span className="tabular text-muted-foreground">{Math.round(progress?.progress_percentage ?? 0)}%</span>
              </div>
              <div className="mt-3 h-2 overflow-hidden rounded-full bg-muted">
                <div
                  className="h-full origin-left rounded-full bg-primary transition-transform duration-300 ease-out"
                  style={{ transform: `scaleX(${Math.min(progress?.progress_percentage ?? 0, 100) / 100})` }}
                />
              </div>
            </div>
          )}

          {error && (
            <div className="flex gap-3 rounded-nested bg-muted p-4" role="alert">
              <Warning className="mt-0.5 size-5 shrink-0 text-destructive-ink" aria-hidden />
              <p className="min-w-0 break-words text-sm">{error}</p>
            </div>
          )}
        </div>

        <DialogFooter className={cn(isProcessing && 'justify-center')}>
          {!isProcessing && !error && (
            <>
              <Button variant="outline" size="main" onClick={() => onOpenChange(false)}>
                {t('cancel')}
              </Button>
              <Button size="main" onClick={() => void start()} disabled={!fileInfo}>
                <ImportIcon />
                {t('importStart')}
              </Button>
            </>
          )}
          {isProcessing && (
            <Button variant="outline" size="main" onClick={() => void cancel()}>
              {t('importCancel')}
            </Button>
          )}
          {error && (
            <>
              <Button variant="outline" size="main" onClick={() => onOpenChange(false)}>
                {t('close')}
              </Button>
              <Button size="main" onClick={reset}>
                <ArrowClockwise />
                {t('retry')}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
    </ShadeIcons>
  );
}
