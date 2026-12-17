// Экран «Встреча» в бенто: плитка-шапка (название, мета, действия таблетками),
// ниже плитки. Главное транскрипт, он открыт сразу одним текстовым потоком.
// Итоги вторичны: кнопка Indigo «Сделать итоги» в шапке, готовые итоги отдельной
// плиткой Indigo, свёрнутой в полосу-заголовок, пока её не раскроют.
// Встреча без реплик показывает плитку Giants «Речь не распознана» с действиями.

'use client';

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  CaretDown,
  FolderOpen,
  Sparkle,
  Trash,
  Warning,
} from '@phosphor-icons/react';
import { Spinner } from '@/shade/components/ui/spinner';
import { CopyIcon } from '@/shade/components/CopyIcon';
import { BackButton } from '@/shade/components/BackButton';
import { isDiscarded } from '@/shade/lib/recording-marks';
import { isTrashed, loadTrash, onTrashChange, restoreMeeting } from '@/shade/lib/meeting-trash';
import { Button } from '@/shade/components/ui/button';
import { Skeleton } from '@/shade/components/ui/skeleton';
import { Alert, AlertDescription, AlertTitle } from '@/shade/components/ui/alert';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/shade/components/ui/tooltip';
import { Page, TILE } from '@/shade/components/Page';
import { VoiceGlow, useGlowPresence } from '@/shade/components/VoiceGlow';
import { DeleteMeetingDialog } from '@/shade/components/DeleteMeetingDialog';
import { copyToClipboard } from '@/shade/lib/clipboard';
import { ErrorDetails } from '@/shade/components/ErrorDetails';
import { TranscriptList } from '@/shade/components/TranscriptList';
import { deleteMeeting, toastTrashed, openMeetingFolder, renameMeeting } from '@/shade/lib/meeting-actions';
import { readStoredOutcome } from '@/shade/lib/recording-outcome';
import { onTitleSet, titler } from '@/shade/lib/title-service';
import {
  markdownToPlain,
  summaryForPage,
  transcriptAsText,
  useMeeting,
  type FriendlyError,
  type SummaryState,
} from '@/shade/lib/meeting';
import { checkReadyToRecord, type StartBlocker } from '@/shade/lib/recording';
import { shownSegments } from '@/shade/lib/transcript-view';
import { shadeToast } from '@/shade/lib/toasts';
import { editableTitle, formatDateTime, formatDuration, formatNumber, shownTitle as titleForDisplay } from '@/shade/lib/format';
import { InlineRename } from '@/shade/components/InlineRename';
import { useTitleReveal } from '@/shade/components/TitleReveal';
import { countWords, MIN_SUMMARY_WORDS } from '@/shade/lib/speech';
import { useRecordingControls } from '@/shade/lib/recording-controls';
import { cn } from '@/shade/lib/utils';
import { t, tf, type StringKey } from '@/shade/strings';
import { useSidebar } from '@/components/Sidebar/SidebarProvider';
import { usePermissionCheck } from '@/hooks/usePermissionCheck';
import { RerecognizeDialog } from '@/shade/components/RerecognizeDialog';
import { ModelWaitCard, SummaryErrorCard } from '@/shade/components/SummaryCards';
import { fallsBackToLocal } from '@/shade/lib/summary-error';
import { summaryPreview } from '@/shade/lib/summary-preview';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/shade/components/ui/dropdown-menu';
import { useLang } from '@/shade/lib/lang';
import { recoveredLabel, useRecoveredMark } from '@/shade/lib/crash-recovery';
import { autoStopLine, readAutoStop } from '@/shade/lib/recording-watch';
import { useFeedbackOffer } from '@/shade/lib/feedback/store';
import { TRANSCRIPT_REPLACED_EVENT } from '@/shade/lib/english-heard-app';
import { ArrowClockwise, ArrowCounterClockwise, CheckIcon, DotsThreeIcon, MicrophoneSlash } from '@/shade/components/icons';

// Колонка текста: строки реплик не длиннее 760 px, дальше читать тяжело
const MEASURE = 'max-w-[760px]';

// Кнопки на цветной плитке роли: главная тёмная таблетка (#111, белый текст),
// вторичные полупрозрачным затемнением, текст #111
const ON_ROLE_MAIN = 'bg-on-role text-white hover:bg-on-role/90';
const ON_ROLE_SOFT = 'bg-black/10 text-on-role hover:bg-black/15';

function BackLink() {
  useLang();
  return <BackButton label={t('back')} href="/" />;
}

function ErrorAlert({ title, error, onRetry }: { title: string; error: FriendlyError; onRetry?: () => void }) {
  useLang();
  return (
    // В колонке плиток ошибка тоже плитка
    <Alert variant="destructive" className="rounded-tile bg-card p-5">
      <Warning />
      <div>
        <AlertTitle>{title}</AlertTitle>
        <AlertDescription>
          <p>{error.message}</p>
          <div className="mt-4 flex flex-wrap items-center gap-3">
            {onRetry && (
              <Button variant="outline" size="main" onClick={onRetry}>
                <ArrowClockwise />
                {t('retry')}
              </Button>
            )}
            <ErrorDetails raw={error.raw} />
          </div>
        </AlertDescription>
      </div>
    </Alert>
  );
}

/** Название встречи с переименованием на месте. В базе хранится то, что ввёл человек. */
function Title({ id, shown, editable, onRename }: { id: string; shown: string; editable: string; onRename: (next: string) => Promise<void> }) {
  useLang();
  const [editing, setEditing] = useState(false);
  // Модель придумывает название: вместо даты мерцают пиксели; придумала: пиксели рассыпаются в название (TitleReveal.tsx)
  const reveal = useTitleReveal<HTMLSpanElement>(id, shown);
  const begin = () => setEditing(true);

  if (editing) {
    return (
      <InlineRename
        initial={editable}
        onSave={async (next) => {
          try {
            await onRename(next);
          } catch (error) {
            shadeToast.error(t('renameFailed'), { description: String(error) });
            throw error;
          }
        }}
        onClose={() => setEditing(false)}
        inputClassName="h-14 text-2xl font-bold"
        buttonClassName="size-14"
      />
    );
  }

  // Карандаша нет: само название кликабельно. Наведение подсвечивает его подложкой
  // колодца, клик или Enter начинают переименование
  return (
    <h1 className="min-w-0 text-[36px] font-bold leading-10 tracking-tight">
      <button
        type="button"
        onClick={begin}
        title={t('renameHint')}
        aria-label={`${reveal.pending ? t('titleGenerating') : shown}. ${t('renameHint')}`}
        aria-busy={reveal.pending || undefined}
        className="-mx-2 line-clamp-2 max-w-full cursor-text rounded-nested px-2 py-1 text-left transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {/* Холст проявления лежит на этом span, а не на кнопке: так он привязан к самому тексту */}
        <span ref={reveal.ref} className="relative">
          {reveal.content}
        </span>
      </button>
    </h1>
  );
}

type Cause = StartBlocker['kind'] | 'silence' | 'heard-no-text';

const CAUSE: Record<Cause, StringKey> = {
  'no-model': 'silentNoModel',
  'model-downloading': 'silentNoModel',
  'no-microphone': 'silentNoMic',
  'mic-denied': 'silentNoMic',
  'check-failed': 'silentUnknown',
  silence: 'silentUnknown',
  'heard-no-text': 'silentHeard',
};

/**
 * Запись есть, реплик нет. Звук может быть ценен (не было модели или доступа),
 * поэтому ничего не удаляем: объясняем вероятную причину и даём действия.
 */
function SilentRecording({
  folder,
  canRetranscribe,
  onRetranscribe,
  onOpenFolder,
  onDelete,
}: {
  folder: string | null;
  canRetranscribe: boolean;
  onRetranscribe: () => void;
  onOpenFolder: () => void;
  onDelete: () => void;
}) {
  useLang();
  const { checkPermissions } = usePermissionCheck();
  const [cause, setCause] = useState<Cause | null>(null);

  useEffect(() => {
    let alive = true;
    // Свежая запись: Shade знает, что детектор речи слышал голос, а текста не было
    const outcome = readStoredOutcome(folder);
    void checkReadyToRecord(checkPermissions).then((b) => {
      if (!alive) return;
      if (b) setCause(b.kind);
      else setCause(outcome?.verdict === 'unrecognized' && outcome.vadSegments > 0 ? 'heard-no-text' : 'silence');
    });
    return () => {
      alive = false;
    };
    // checkPermissions из оригинального хука меняется на каждом рендере
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const needModel = cause === 'no-model' || cause === 'model-downloading';

  return (
    // Плитка Giants: роль «Не распознано и предупреждения», текст #111 (6,1:1)
    <section className="shade-role shade-role-giants rounded-tile p-5" role="status" aria-labelledby="silent-title">
      <span className="flex size-12 items-center justify-center rounded-full bg-black/10" aria-hidden>
        <MicrophoneSlash className="size-5" />
      </span>
      <h2 id="silent-title" className="mt-4 text-[22px] font-bold leading-7 tracking-tight">
        {t('silentTitle')}
      </h2>
      <p className="mt-1 max-w-xl text-[15px] text-muted-foreground">{cause ? t(CAUSE[cause]) : t('loading')}</p>
      <div className="mt-5 flex flex-wrap gap-2">
        {needModel ? (
          <Button asChild size="main" className={ON_ROLE_MAIN}>
            <Link href="/settings?tab=transcription">{t('downloadModel')}</Link>
          </Button>
        ) : (
          canRetranscribe && (
            <Button size="main" className={ON_ROLE_MAIN} onClick={onRetranscribe}>
              <ArrowClockwise />
              {t('retranscribe')}
            </Button>
          )
        )}
        <Button variant="ghost" size="main" className={ON_ROLE_SOFT} onClick={onOpenFolder}>
          <FolderOpen />
          {t('openRecordingFolder')}
        </Button>
        <Button variant="ghost" size="main" className={ON_ROLE_SOFT} onClick={onDelete}>
          <Trash />
          {t('delete')}
        </Button>
      </div>
    </section>
  );
}


/** Итоги над транскриптом: только когда они есть, готовятся или не получились. */
function SummaryBlock({
  summary,
  title,
  onRetry,
  onModelRetry,
}: {
  summary: SummaryState;
  /** «Повторить» загрузку модели итогов после того, как сами повторы не помогли. */
  onModelRetry: () => void;
  /** Название в шапке: заголовок итогов, который его повторяет, не показывается. */
  title: string;
  /** «Повторить» после ошибки итогов; нет у короткой встречи и во время записи. Готовые итоги заново не делаются: кнопки «Сделать заново» нет (решение владельца 2026-11-17). */
  onRetry?: () => void;
}) {
  useLang();
  // Свёрнуты по умолчанию: главное на странице транскрипт. Раскрываются сами,
  // когда итоги только что сделаны на этой странице.
  const [open, setOpen] = useState(false);
  const wasProcessing = useRef(false);
  useEffect(() => {
    if (summary.kind === 'processing') wasProcessing.current = true;
    else if (summary.kind === 'ready' && wasProcessing.current) {
      wasProcessing.current = false;
      setOpen(true);
    }
  }, [summary.kind]);

  // Итоги: спокойная белая полоса, как плитка транскрипта (не акцент экрана, решение владельца 2026-11-17).
  // Пока итоги готовятся: та же полоса, что у готовых (та же высота, без прыжка), в круге
  // Spinner; плитки-заглушки (Skeleton) под ней нет: итоги показываются, когда готовы. Единственный
  // эффект экрана: свечение «думает» у нижнего края транскрипта (VoiceGlow, docs/ui/foundations.md «Эффекты»)
  if (summary.kind === 'processing') {
    return (
      <section className="flex flex-col gap-2" role="status" aria-live="polite" aria-busy="true">
        <div className="flex items-center gap-2 rounded-tile bg-card p-3">
          <div className="flex min-h-12 flex-1 items-center gap-3 pr-3">
            <span className="flex size-12 shrink-0 items-center justify-center rounded-full bg-muted" aria-hidden>
              <Spinner />
            </span>
            {/* Одной строкой, как у готовых итогов: значок, название и подсказка на одной линии по центру */}
            <span className="flex min-w-0 items-center gap-3">
              <span className="shrink-0 text-lg font-bold tracking-tight">{t('summaryProcessing')}</span>
              <span className="min-w-0 truncate text-sm text-muted-foreground">{t('summaryProcessingHint')}</span>
            </span>
          </div>
        </div>
      </section>
    );
  }

  if (summary.kind === 'model') return <ModelWaitCard wait={summary.wait} onRetry={onModelRetry} />;

  if (summary.kind === 'failed') {
    return <SummaryErrorCard failure={summary.error} onRetry={onRetry} />;
  }

  if (summary.kind !== 'ready') return null;

  return (
    // Полоса-заголовок нейтральная; раскрытый текст на плитке под ней
    <section className="flex flex-col gap-2" aria-labelledby="summary-title">
      {/* Вся полоса одна кнопка: наведение красит весь фон (белый становится чуть серым), а не только область внутри */}
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-controls="summary-body"
        className="group flex min-h-[72px] w-full items-center gap-3 rounded-tile bg-card p-3 pr-6 text-left transition-colors hover:bg-[color-mix(in_srgb,hsl(var(--card))_96%,hsl(var(--foreground)))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span className="flex size-12 shrink-0 items-center justify-center rounded-full bg-muted transition-colors group-hover:bg-input" aria-hidden>
          <Sparkle className="size-5 text-muted-foreground" />
        </span>
        <span id="summary-title" className="text-lg font-bold tracking-tight">
          {t('summary')}
        </span>
        <span className="hidden text-sm text-muted-foreground sm:inline">{t('summaryOpenHint')}</span>
        {/* Шеврон `bold` (не залитый треугольник), серый, как остальной второстепенный текст. Вниз, когда свёрнуто, вверх, когда раскрыто */}
        <CaretDown weight="bold" className={cn('ml-auto size-4 shrink-0 text-muted-foreground transition-transform', open && 'rotate-180')} aria-hidden />
        <span className="sr-only">{open ? t('collapse') : t('expand')}</span>
      </button>
      {open && (
        <article
          id="summary-body"
          className={cn(
            TILE,
            'prose prose-neutral max-w-none dark:prose-invert [&>*]:max-w-[760px] prose-headings:font-bold prose-headings:tracking-tight prose-h1:text-xl prose-h2:text-base prose-h3:text-[15px] prose-p:leading-7 prose-p:text-pretty prose-li:text-pretty prose-li:my-1 prose-table:text-sm prose-th:text-left',
          )}
        >
          <ReactMarkdown remarkPlugins={[remarkGfm]}>{summaryForPage(summary.markdown, title)}</ReactMarkdown>
        </article>
      )}
    </section>
  );
}

/** Копирование и экспорт в одном месте: транскрипт и итоги, текстом или Markdown. */
/**
 * «Копировать» одним нажатием, без меню: текстом итоги (если есть) и транскрипт
 * целиком. Отклик на самой кнопке: на 1,5 с она становится «Скопировано» с
 * галочкой, тост не нужен. То же по ⌘⇧C (Ctrl+Shift+C не на Mac) на странице встречи.
 */
function CopyButton({ disabled, getText }: { disabled: boolean; getText: () => Promise<string> }) {
  useLang();
  const [state, setState] = useState<'idle' | 'busy' | 'done'>('idle');
  const [hotkey, setHotkey] = useState('⌘⇧C');
  useEffect(() => {
    if (!/Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)) setHotkey('Ctrl+Shift+C');
  }, []);
  const run = useCallback(async () => {
    if (disabled) return;
    setState('busy');
    try {
      const ok = await copyToClipboard(await getText());
      if (!ok) throw new Error('copy');
      setState('done');
      setTimeout(() => setState('idle'), 1500);
    } catch {
      setState('idle');
      shadeToast.error(t('copyFailed'));
    }
  }, [disabled, getText]);
  const runRef = useRef(run);
  runRef.current = run;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || !e.shiftKey || e.altKey || e.code !== 'KeyC') return;
      // Выделенный текст копируется как обычно, сочетание без выделения копирует всё
      if (window.getSelection()?.toString()) return;
      e.preventDefault();
      void runRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const button = (
    <Button
      variant="outline"
      size="main"
      disabled={disabled || state === 'busy'}
      onClick={() => void run()}
      aria-keyshortcuts="Meta+Shift+C Control+Shift+C"
      aria-label={disabled ? `${t('copy')}: ${t('nothingToCopy')}` : undefined}
      className="min-w-[180px]"
    >
      {/* Галочка тоньше общей линии (20 вместо ICON_LINE 24): рядом с текстом 15/500 в кнопке 56 px
          полная толщина читается жирнее букв, 20 по штриху совпадает с ними (владелец 26.11.2026) */}
      {state === 'busy' ? <Spinner tone="inherit" /> : state === 'done' ? <CheckIcon line={20} /> : <CopyIcon />}
      <span aria-live="polite">{state === 'done' ? t('copiedShort') : t('copy')}</span>
    </Button>
  );
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {disabled ? (
          <span tabIndex={0} className="rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            {button}
          </span>
        ) : (
          button
        )}
      </TooltipTrigger>
      <TooltipContent>{disabled ? t('nothingToCopy') : `${t('copyAllHint')} · ${hotkey}`}</TooltipContent>
    </Tooltip>
  );
}

function IconAction({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="secondary"
          size="icon"
          className="size-14 [&_svg]:size-5"
          onClick={onClick}
          aria-label={label}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

function LoadingState() {
  useLang();
  return (
    <Page
      layout="bento"
      leading={<Skeleton className="size-14 rounded-full" />}
      hero={
        <div role="status" aria-busy="true" aria-label={t('loading')}>
          <Skeleton className="h-10 w-2/3 rounded-full" />
          <Skeleton className="mt-4 h-5 w-64 rounded-full" />
        </div>
      }
    >
      <div className={cn(TILE, 'space-y-5')} aria-hidden>
        {[0, 1, 2, 3, 4].map((i) => (
          <div key={i} className="grid grid-cols-[3.5rem_1fr] gap-x-4">
            <Skeleton className="ml-auto h-4 w-9 rounded-lg" />
            <div className="space-y-2">
              <Skeleton className="h-4 w-full rounded-lg" />
              <Skeleton className="h-4 w-2/3 rounded-lg" />
            </div>
          </div>
        ))}
      </div>
    </Page>
  );
}

/** Встреча в корзине, открытая по адресу: что случилось и «Восстановить». */
function InTrash({ id, title }: { id: string; title: string }) {
  useLang();
  const [busy, setBusy] = useState(false);
  const restore = async () => {
    setBusy(true);
    try {
      await restoreMeeting(id);
      shadeToast.success(t('restored'), { description: title });
    } catch (error) {
      shadeToast.error(t('restoreFailed'), { description: String(error) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Page layout="bento" leading={<BackLink />}>
      <div className={cn(TILE, 'py-10')}>
        <h1 className="text-balance text-[36px] font-bold leading-10 tracking-tight">{t('inTrashTitle')}</h1>
        <p className="mt-2 max-w-md text-pretty text-[15px] text-muted-foreground">{t('inTrashHint')}</p>
        <Button size="main" className="mt-6" onClick={() => void restore()} disabled={busy}>
          {busy ? <Spinner tone="inherit" /> : <ArrowCounterClockwise />}
          {t('restore')}
        </Button>
      </div>
    </Page>
  );
}

function MeetingDetailsContent() {
  useLang();
  const params = useSearchParams();
  const meetingId = params.get('id');
  const router = useRouter();
  const m = useMeeting(meetingId);
  const { meetings, setMeetings, refetchMeetings } = useSidebar();
  // «Подвести итоги» (и «Повторить» после ошибки): когда итоги будут готовы, название создаётся вместе
  // с ними, если его не задал человек (title-service.ts). Следим по ядру, страница может быть уже закрыта
  // Следить начинаем, когда ядро приняло запуск: иначе наблюдатель увидел бы прошлый отказ как новый
  // local: «Повторить» после отказа облака (нет ключа, нет сети и подобное) сразу делает итоги моделью на Mac
  const generate = (opts: { local?: boolean } = {}) => {
    void m.generateSummary(() => {
      if (meetingId) void titler.watchSummary(meetingId);
    }, opts);
  };
  // Название придумано в фоне: страница показывает его сразу
  const setTitle = m.setTitle;
  useEffect(() => onTitleSet((id, title) => id === meetingId && setTitle(title)), [meetingId, setTitle]);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [retranscribe, setRetranscribe] = useState(false);
  // Новый текст готов, а окно «Распознать заново» ещё открыто: перечитать встречу после закрытия.
  // Перечитывание сразу показало бы экран загрузки, окно пересоздалось бы и потеряло «Готово»
  const retranscribeOpen = useRef(false);
  retranscribeOpen.current = retranscribe;
  const reloadAfterRerec = useRef(false);
  // «Вернуть» после «Услышан английский» (lib/english-heard.ts): текст заменён не окном, перечитать
  const retryRef = useRef(m.retry);
  retryRef.current = m.retry;
  useEffect(() => {
    const onReplaced = (e: Event) => {
      if ((e as CustomEvent<{ meetingId?: string }>).detail?.meetingId === meetingId) void retryRef.current();
    };
    window.addEventListener(TRANSCRIPT_REPLACED_EVENT, onReplaced);
    return () => window.removeEventListener(TRANSCRIPT_REPLACED_EVENT, onReplaced);
  }, [meetingId]);
  const [trashed, setTrashed] = useState(() => (meetingId ? isTrashed(meetingId) : false));
  useEffect(() => {
    const sync = () => setTrashed(meetingId ? isTrashed(meetingId) : false);
    sync();
    // Кеш мог потеряться: сверить с метками на диске
    void loadTrash().then(sync);
    return onTrashChange(sync);
  }, [meetingId]);

  const meta = m.meeting.kind === 'ready' ? m.meeting.meta : null;
  // Запись оборвал сбой, встречу восстановили при запуске (lib/crash-recovery.ts)
  const recovered = useRecoveredMark(meta?.id);
  // Автоматическое название показываем датой «Встреча 7 ноября, 09:40», пока итоги ИИ
  // не дали своё: из текста встречи название не берём (format.ts, shownTitle)
  const shownTitle = meta ? titleForDisplay(meta.title) : '';
  // Реплики-галлюцинации на тишине («Thank you.», «Продолжение следует...») не показываем,
  // в базе они остаются (speech.ts, isShownText). Соседние куски с паузой меньше 1,5 с одной
  // репликой (transcript-view.ts, mergeSegments), в базе как были
  const visible = useMemo(() => shownSegments(m.segments), [m.segments]);

  // Оригинальная страница встречи по ?source=recording запускает итоги сама.
  // В Shade итоги делаются только по кнопке, поэтому метку убираем из адреса.
  // ?summarize=1: «Подвести итоги» снаружи страницы — запускаем один раз, когда
  // встреча загружена и итогов ещё нет, потом метку тоже убираем
  const summarize = params.get('summarize') === '1';
  const asked = useRef(false);
  const segmentsReady = m.meeting.kind === 'ready' && m.summary.kind !== 'loading';
  useEffect(() => {
    if (!summarize || asked.current || !segmentsReady) return;
    asked.current = true;
    if (m.summary.kind === 'empty' && countWords(m.segments.map((x) => x.text).join(' ')) >= MIN_SUMMARY_WORDS) generate();
  }, [summarize, segmentsReady, m]);
  useEffect(() => {
    if (!meetingId) return;
    if (params.get('source') || (summarize && asked.current)) router.replace(`/meeting-details?id=${encodeURIComponent(meetingId)}`, { scroll: false });
  }, [meetingId, params, router, summarize, segmentsReady]);

  useEffect(() => {
    if (shownTitle) document.title = `${shownTitle} · ${t('appName')}`;
    return () => {
      document.title = t('appName');
    };
  }, [shownTitle]);

  // Пока ИИ готовит итоги: свечение «думает»; готово или ошибка: уходит за 0,4 с
  const glow = useGlowPresence(m.summary.kind === 'processing' ? 'think' : null);

  // «Как вам Shade?»: человек открыл итоги успешно завершённой встречи (lib/feedback). Карточку
  // ставит док, правила в policy.ts (запись от 10 минут); восстановленная после сбоя и встреча в корзине не в счёт
  const recordingNow = useRecordingControls().isRecording;
  useFeedbackOffer({ meetingId: meta?.id ?? null, summaryReady: m.summary.kind === 'ready', recovered: Boolean(recovered), recording: recordingNow, durationSec: m.duration, trashed });

  if (m.meeting.kind === 'loading') return <LoadingState />;

  if (m.meeting.kind === 'not-found') {
    return (
      <Page layout="bento" leading={<BackLink />}>
        <div className={cn(TILE, 'py-10')}>
          <h1 className="text-[36px] font-bold leading-10 tracking-tight">{t('meetingNotFound')}</h1>
          <p className="mt-2 max-w-md text-[15px] text-muted-foreground">{t('meetingNotFoundHint')}</p>
        </div>
      </Page>
    );
  }

  if (m.meeting.kind === 'error' || !meta) {
    return (
      <Page layout="bento" leading={<BackLink />}>
        {m.meeting.kind === 'error' && <ErrorAlert title={t('meetingError')} error={m.meeting.error} onRetry={() => void m.retry()} />}
      </Page>
    );
  }

  // Запись с пометкой «не сохранять» (решение после стопа) по прямому адресу не открывается
  if (isDiscarded(meta)) {
    return (
      <Page layout="bento" leading={<BackLink />}>
        <div className={cn(TILE, 'py-10')}>
          <h1 className="text-[36px] font-bold leading-10 tracking-tight">{t('notSavedTitle')}</h1>
          <p className="mt-2 max-w-md text-[15px] text-muted-foreground">{t('notSavedHint')}</p>
        </div>
      </Page>
    );
  }

  // Удалена человеком: лежит в корзине 30 дней, по адресу открывается только с «Восстановить»
  if (trashed) return <InTrash id={meta.id} title={shownTitle} />;

  // Пусто и тогда, когда все реплики оказались галлюцинациями на тишине
  const empty = m.total === 0 || (!m.hasMore && visible.length === 0);
  // Дата всегда в мете: у названия-темы её иначе нет, а когда название придумывается позже, мета не прыгает
  const date = formatDateTime(meta.created_at);
  const duration = formatDuration(m.duration);
  const autoStopped = readAutoStop(meta.folder_path);
  // Мета подписью и значением: дата, длительность, реплики
  const facts = [
    date && { label: t('metaDate'), value: date },
    duration && { label: t('metaDuration'), value: duration },
    recovered && { label: t('metaRecording'), value: recoveredLabel(recovered) },
    // Запись остановил сторож (15 минут тишины, пропал звук): recording-watch.ts
    autoStopped && { label: t('metaRecording'), value: autoStopLine(autoStopped) },
    { label: t('metaReplies'), value: formatNumber(m.hasMore ? m.total : visible.length) },
  ].filter(Boolean) as Array<{ label: string; value: string }>;
  const summaryReady = m.summary.kind === 'ready' ? m.summary.markdown : null;
  // «Подвести итоги» только когда есть из чего: запись остановлена (во время записи
  // кнопки нет) и в тексте не меньше MIN_SUMMARY_WORDS слов (speech.ts). Иначе модель
  // заполнила бы разделы заглушками «Ничего не отмечено». Итоги, сделанные раньше, видны
  // при любой длине
  // Хук вызван выше, до ранних return (иначе порядок хуков меняется между загрузкой и готовой встречей)
  const isRecording = recordingNow;
  // «Распознать заново» есть у каждой встречи с сохранённым звуком, пока не идёт запись
  const canRetranscribe = Boolean(meta.folder_path) && !isRecording;
  const enoughText = m.hasMore || countWords(m.segments.map((x) => x.text).join(' ')) >= MIN_SUMMARY_WORDS;
  const canSummarize = !empty && enoughText && !isRecording;
  // Снимки карточек на заглушках: ?summaryError=<класс> или ?summaryModel=missing|downloading|failed (lib/summary-preview.ts)
  const summary = summaryPreview(params) ?? m.summary;
  const showSummary = !empty && (summary.kind === 'ready' || summary.kind === 'processing' || summary.kind === 'model' || (summary.kind === 'failed' && canSummarize));
  // «Подвести итоги» в шапке, только пока итогов нет: ход генерации, ошибка
  // и «Повторить» показываются в блоке итогов над транскриптом
  const showGenerate = canSummarize && summary.kind === 'empty';

  const rename = async (title: string) => {
    await renameMeeting(meta.id, title);
    m.setTitle(title);
    setMeetings(meetings.map((x) => (x.id === meta.id ? { ...x, title } : x)));
    shadeToast.success(t('renamed'));
  };

  const remove = async () => {
    try {
      await deleteMeeting(meta.id);
      await refetchMeetings();
      setConfirmDelete(false);
      toastTrashed(meta.id, meta.title);
      router.push('/');
    } catch (error) {
      shadeToast.error(t('deleteFailed'), { description: String(error) });
    }
  };

  const openFolder = () =>
    void openMeetingFolder(meta.id).catch((error) => shadeToast.error(t('openFolderFailed'), { description: String(error) }));

  // Полоса: «Назад» и действия; большое название и мета прокручиваются с контентом, при
  // прокрутке в полосе остаётся короткое название (Page, large title)
  const actions = (
    <>
      {showGenerate && (
        // 56 px, нейтральная: итоги не главный акцент экрана
        <Button variant="secondary" size="main" onClick={() => generate()}>
          <Sparkle />
          {t('generateSummary')}
        </Button>
      )}
      <CopyButton
        disabled={empty}
        getText={async () => {
          // Копируется то же, что видно: без галлюцинаций, склеенное по паузам
          const transcript = transcriptAsText(shownSegments(await m.loadAll()));
          const summaryText = showSummary && summaryReady ? markdownToPlain(summaryForPage(summaryReady, shownTitle)) : null;
          return summaryText ? `${shownTitle}\n\n${t('summary')}\n${summaryText}\n\n${t('transcript')}\n${transcript}` : transcript;
        }}
      />
      <IconAction label={t('openRecordingFolder')} onClick={openFolder}>
        <FolderOpen />
      </IconAction>
      {canRetranscribe && (
        // Меню «Ещё»: «Распознать заново» не главная кнопка страницы
        <DropdownMenu>
          <Tooltip>
            <TooltipTrigger asChild>
              <DropdownMenuTrigger asChild>
                <Button variant="secondary" size="icon" className="size-14 [&_svg]:size-5" aria-label={t('rerecMenu')}>
                  <DotsThreeIcon />
                </Button>
              </DropdownMenuTrigger>
            </TooltipTrigger>
            <TooltipContent>{t('rerecMenu')}</TooltipContent>
          </Tooltip>
          <DropdownMenuContent>
            <DropdownMenuItem onSelect={() => setRetranscribe(true)}>
              <ArrowClockwise />
              {t('rerecTitle')}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      <IconAction label={t('deleteMeeting')} onClick={() => setConfirmDelete(true)}>
        <Trash />
      </IconAction>
    </>
  );
  const hero = (
    <div className="min-w-0">
      <Title id={meta.id} shown={shownTitle} editable={editableTitle(meta.title)} onRename={rename} />
      <dl className="mt-3 flex flex-wrap gap-x-8 gap-y-2">
        {facts.map((f) => (
          <div key={f.label} className="min-w-0">
            <dt className="text-xs font-medium text-muted-foreground">{f.label}</dt>
            <dd className="tabular text-[15px] font-medium">{f.value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );

  return (
    <Page layout="bento" leading={<BackLink />} title={shownTitle} actions={actions} hero={hero}>
      {empty ? (
        <SilentRecording
          folder={meta.folder_path ?? null}
          canRetranscribe={canRetranscribe}
          onRetranscribe={() => setRetranscribe(true)}
          onOpenFolder={openFolder}
          onDelete={() => setConfirmDelete(true)}
        />
      ) : (
        <>
          {showSummary && (
            <SummaryBlock
              summary={summary}
              title={shownTitle}
              onRetry={canSummarize ? () => generate({ local: summary.kind === 'failed' && fallsBackToLocal(summary.error.cls) }) : undefined}
              onModelRetry={m.downloadModel}
            />
          )}
          {/* Транскрипт отдельной плиткой одним текстовым потоком, колонка до 760 px */}
          {/* Пока ИИ готовит итоги, по нижнему краю транскрипта свечение «думает» (VoiceGlow);
              запас снизу на высоту свечения, чтобы последняя реплика была над ним */}
          <section
            aria-label={t('transcript')}
            className={cn(TILE, glow && 'relative isolate')}
            style={glow ? { paddingBottom: 'var(--glow-h)' } : undefined}
          >
            {glow && <VoiceGlow mode={glow} />}
            <div className={MEASURE}>
              <TranscriptList segments={visible} />
            </div>
            {m.hasMore && (
              <div className="flex justify-center pt-6">
                <Button variant="outline" onClick={() => void m.loadMore()} disabled={m.loadingMore}>
                  {m.loadingMore && <Spinner tone="inherit" />}
                  {t('loadMore')} ({tf('ofCount', { a: m.segments.length, b: m.total })})
                </Button>
              </div>
            )}
          </section>
        </>
      )}

      <DeleteMeetingDialog open={confirmDelete} onOpenChange={setConfirmDelete} title={shownTitle} onConfirm={remove} />
      {meta.folder_path && (
        <RerecognizeDialog
          open={retranscribe}
          onOpenChange={(next) => {
            setRetranscribe(next);
            if (!next && reloadAfterRerec.current) {
              reloadAfterRerec.current = false;
              void m.retry();
            }
          }}
          meetingId={meta.id}
          folderPath={meta.folder_path ?? null}
          hasSummary={m.summary.kind === 'ready'}
          onDone={() => {
            if (retranscribeOpen.current) reloadAfterRerec.current = true;
            else void m.retry();
          }}
          onUpdateSummary={() => generate()}
        />
      )}
    </Page>
  );
}

export default function MeetingDetails() {
  return (
    <Suspense fallback={<LoadingState />}>
      <MeetingDetailsContent />
    </Suspense>
  );
}
