// Главная: список встреч и запуск записи. Во время записи на этом же месте
// показывается экран записи, чтобы хуки записи не размонтировались.

'use client';

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { invoke } from '@tauri-apps/api/core';
import { Chats, MagnifyingGlass, Sparkle, Trash, Warning } from '@phosphor-icons/react';
import { Spinner } from '@/shade/components/ui/spinner';
import { ImportIcon } from '@/shade/components/ImportIcon';
import { Button } from '@/shade/components/ui/button';
import { Skeleton } from '@/shade/components/ui/skeleton';
import { ALERT_SECONDARY, Alert, AlertDescription, AlertTitle } from '@/shade/components/ui/alert';
import { ErrorDetails } from '@/shade/components/ErrorDetails';
import { Page } from '@/shade/components/Page';
import ShadeSettings from '@/shade/pages/Settings';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/shade/components/ui/tooltip';
import { DeleteMeetingDialog } from '@/shade/components/DeleteMeetingDialog';
import { MeetingRow, PendingRow, type MeetingListItem } from '@/shade/components/MeetingRow';
import { activeFilter, emptyHint, nothingYet } from '@/shade/lib/home-start';
import { daysLeft, deleteForever, emptyTrash, isTrashed, loadTrash, onTrashChange, restoreMeeting, trashedMeetings, type TrashedMeeting } from '@/shade/lib/meeting-trash';
import { cachedDetails, cachedLines, loadDetails, normalizeForSearch, isSummaryReady, type MeetingDetails as RowDetails } from '@/shade/lib/meeting-details-cache';
import { finishedSummaries, SUMMARY_WATCH_MS } from '@/shade/lib/summary-watch';
import { findInTranscript, type TranscriptMatch } from '@/shade/lib/transcript-search';
import { deleteMeeting, toastTrashed, openMeetingFolder, renameMeeting } from '@/shade/lib/meeting-actions';
import { warmUpRoutes } from '@/shade/lib/open-meeting';
import { shadeToast } from '@/shade/lib/toasts';
import { notifyRestored } from '@/shade/lib/corner-messages';
import { RecordingView } from '@/shade/pages/Recording';
import MeetingDetails from '@/shade/pages/MeetingDetails';
import { type StartBlocker } from '@/shade/lib/recording';
import { useRecordingControls, type FinishState } from '@/shade/lib/recording-controls';
import { previewFinish } from '@/shade/lib/finish-preview';
import { isDiscarded, isKept, marksSnapshot, onMarksChange, purgeDiscarded, setEmptyCleanupAsked } from '@/shade/lib/recording-marks';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from '@/shade/components/ui/dialog';
import { cn } from '@/shade/lib/utils';
import { friendlyError, type FriendlyError } from '@/shade/lib/meeting';
import { dateGroup, displayTitle, displayTitleBrief, quotedName, shownTitle, type DateGroup } from '@/shade/lib/format';
import { t, tDays, tf, tp, trashDays, type StringKey } from '@/shade/strings';
import { useSidebar } from '@/components/Sidebar/SidebarProvider';
import { useImportDialog } from '@/contexts/ImportDialogContext';
import { useConfig } from '@/contexts/ConfigContext';
import { useLang } from '@/shade/lib/lang';
import { onTitleSet } from '@/shade/lib/title-service';
import { TRANSCRIPT_REPLACED_EVENT } from '@/shade/lib/english-heard-app';
import { ArrowClockwise, ArrowCounterClockwise, XIcon } from '@/shade/components/icons';

type ListState =
  | { kind: 'loading' }
  | { kind: 'error'; error: FriendlyError }
  | { kind: 'ready'; meetings: MeetingListItem[] };

/** Подробности пришли: итоги могли появиться или исчезнуть; не прочитались - прежний ответ. */
function withDetails(m: MeetingListItem, details: RowDetails): MeetingListItem {
  return { ...m, details, hasSummary: details.status === 'unknown' ? m.hasSummary : details.status === 'summary' };
}

function useMeetingsList(refreshKey: unknown) {
  useLang();
  const [state, setState] = useState<ListState>({ kind: 'loading' });
  // Одна загрузка за раз: новая отменяет предыдущую, уход со страницы отменяет текущую.
  // Иначе подгрузка подробностей (до 5000 реплик на встречу) копилась бы при каждом
  // перечитывании и забивала канал к ядру, в том числе запросы перехода к встрече.
  const current = useRef<{ cancelled: boolean } | null>(null);

  const load = useCallback(async () => {
    if (current.current) current.current.cancelled = true;
    const signal = { cancelled: false };
    current.current = signal;
    try {
      // Корзину сверяем с метками на диске до показа списка: удалённое не мелькнёт
      const [all] = await Promise.all([invoke<Array<{ id: string; title: string }>>('api_get_meetings'), loadTrash()]);
      // Дату и папку записи ядро отдаёт только в метаданных; число реплик берём одним
      // коротким запросом (limit 1), чтобы пустые записи не мелькнули в списке до подробностей
      // Готовы ли итоги, тоже сразу: иначе число «С итогами» растёт от нуля, пока читаются подробности
      const [metas, counts, summaries] = await Promise.all([

        Promise.allSettled(all.map((m) => invoke<{ created_at?: string; folder_path?: string | null }>('api_get_meeting_metadata', { meetingId: m.id }))),
        Promise.allSettled(
          all.map((m) => invoke<{ total_count?: number }>('api_get_meeting_transcripts', { meetingId: m.id, limit: 1, offset: 0 })),
        ),
        Promise.allSettled(all.map((m) => invoke<{ status?: string; data?: unknown } | null>('api_get_summary', { meetingId: m.id }))),
      ]);
      if (signal.cancelled) return;
      const meetings: MeetingListItem[] = all.map((m, i) => {
        const meta = metas[i];
        const count = counts[i];
        const summary = summaries[i];
        return {
          ...m,
          created_at: meta.status === 'fulfilled' ? meta.value?.created_at : undefined,
          folder_path: meta.status === 'fulfilled' ? (meta.value?.folder_path ?? null) : null,
          transcriptCount: count.status === 'fulfilled' && typeof count.value?.total_count === 'number' ? count.value.total_count : null,
          hasSummary: summary.status === 'fulfilled' && isSummaryReady(summary.value),
          details: cachedDetails(m.id),
        };
      });
      // Встречи с пометкой «не сохранять» не показываются никогда; просроченные удаляются
      if (meetings.some((m) => isDiscarded(m))) void purgeDiscarded();
      // Удалённые человеком лежат в корзине (фильтр «Корзина»), в списке их нет
      const list = meetings.filter((m) => !isDiscarded(m) && !isTrashed(m.id));
      setState({ kind: 'ready', meetings: list });
      // Состояние итогов, длительность, слова и название из содержания догружаются по очереди
      void loadDetails(
        list.map((m) => m.id),
        (id, details) =>
          setState((prev) =>
            prev.kind === 'ready' ? { kind: 'ready', meetings: prev.meetings.map((x) => (x.id === id ? withDetails(x, details) : x)) } : prev,
          ),
        signal,
      );
    } catch (error) {
      if (!signal.cancelled) setState({ kind: 'error', error: friendlyError(error, t('homeLoadHint')) });
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  useEffect(
    () => () => {
      if (current.current) current.current.cancelled = true;
    },
    [],
  );

  // Пока у встречи спиннер «Готовим итоги», спрашиваем ядро, готовы ли они, и перечитываем строку
  const busy = state.kind === 'ready' ? state.meetings.filter((m) => m.details?.status === 'summarizing').map((m) => m.id).join('\n') : '';
  useEffect(() => {
    if (!busy) return;
    const signal = { cancelled: false };
    let timer: ReturnType<typeof setTimeout>;
    const ask = async () => {
      const done = await finishedSummaries(busy.split('\n'), async (meetingId) => {
        const res = await invoke<{ status?: string } | null>('api_get_summary', { meetingId });
        return res?.status ?? '';
      });
      if (signal.cancelled) return;
      if (done.length) {
        await loadDetails(
          done,
          (id, details) =>
            setState((prev) =>
              prev.kind === 'ready' ? { kind: 'ready', meetings: prev.meetings.map((x) => (x.id === id ? withDetails(x, details) : x)) } : prev,
            ),
          signal,
        );
      }
      if (!signal.cancelled) timer = setTimeout(() => void ask(), SUMMARY_WATCH_MS);
    };
    timer = setTimeout(() => void ask(), SUMMARY_WATCH_MS);
    return () => {
      signal.cancelled = true;
      clearTimeout(timer);
    };
  }, [busy]);

  // «Вернуть» и решение после стопа меняют пометки: перечитать список
  useEffect(() => onMarksChange(() => void load()), [load]);
  // Удалили или вернули из корзины: перечитать список
  useEffect(() => onTrashChange(() => void load()), [load]);

  // Текст встречи заменили (распознали заново или «Вернуть»): слова и поиск по новому тексту
  useEffect(() => {
    const signal = { cancelled: false };
    const onReplaced = (e: Event) => {
      const id = (e as CustomEvent<{ meetingId?: string }>).detail?.meetingId;
      if (!id) return;
      void loadDetails(
        [id],
        (_, details) => setState((prev) => (prev.kind === 'ready' ? { kind: 'ready', meetings: prev.meetings.map((x) => (x.id === id ? withDetails(x, details) : x)) } : prev)),
        signal,
      );
    };
    window.addEventListener(TRANSCRIPT_REPLACED_EVENT, onReplaced);
    return () => {
      signal.cancelled = true;
      window.removeEventListener(TRANSCRIPT_REPLACED_EVENT, onReplaced);
    };
  }, []);

  // Разработка: заранее скомпилировать страницу встречи, иначе первый клик ждёт 5–7 с
  useEffect(() => warmUpRoutes(), []);

  return { state, setState, reload: () => load() };
}

// Про микрофон (нет доступа, нет устройства) говорит карточка у кнопки записи (MicNotices),
// здесь только модель распознавания
const BLOCKER: Record<'no-model' | 'model-downloading', { title: StringKey; hint: StringKey; action: StringKey; href: string }> = {
  'no-model': { title: 'blockNoModel', hint: 'blockNoModelHint', action: 'downloadModel', href: '/settings?tab=transcription' },
  'model-downloading': { title: 'blockDownloading', hint: 'blockDownloadingHint', action: 'showDownload', href: '/settings?tab=transcription' },
};

/** Почему запись не началась и как это исправить. Фокус переходит на кнопку исправления. */
function StartBlockerPanel({ blocker, onRetry, onClose }: { blocker: StartBlocker; onRetry: () => void; onClose: () => void }) {
  useLang();
  const actionRef = useRef<HTMLAnchorElement & HTMLButtonElement>(null);
  useEffect(() => actionRef.current?.focus(), [blocker]);
  if (blocker.kind !== 'no-model' && blocker.kind !== 'model-downloading') return null;
  const copy = BLOCKER[blocker.kind];

  return (
    <Alert aria-live="polite">
      <Warning />
      <div>
        <AlertTitle>{t(copy.title)}</AlertTitle>
        <AlertDescription>
          <p>{t(copy.hint)}</p>
          <div className="mt-4 flex flex-wrap gap-3">
            <Button asChild size="main">
              <Link ref={actionRef} href={copy.href}>
                {t(copy.action)}
              </Link>
            </Button>
            {blocker.kind !== 'no-model' && (
              <Button variant="outline" size="main" className={ALERT_SECONDARY} onClick={onRetry}>
                <ArrowClockwise />
                {t('checkAgain')}
              </Button>
            )}
            <Button variant="ghost" size="main" onClick={onClose}>
              {t('later')}
            </Button>
          </div>
        </AlertDescription>
      </div>
    </Alert>
  );
}

/**
 * Пустой результат фильтра: иконка в круге, заголовок и подсказка, слева по краю списка.
 * start: встреч ещё не было, и это весь экран: по центру над кнопкой записи (.shade-home-start);
 * под сообщением об ошибке без растяжки на высоту, чтобы не появилась прокрутка.
 */
function EmptyFilter({
  title,
  hint,
  icon: Icon = Chats,
  start,
  children,
}: {
  title: string;
  hint: string;
  icon?: typeof Chats;
  start?: 'alone' | 'under-alert';
  children?: React.ReactNode;
}) {
  return (
    <div className={cn('flex flex-col', start ? 'items-center text-center' : 'items-start py-10', start === 'alone' && 'shade-home-start', start === 'under-alert' && 'py-6')}>
      <span className="flex size-12 items-center justify-center rounded-full bg-muted text-muted-foreground" aria-hidden>
        <Icon className="size-5" />
      </span>
      <h2 className="mt-4 text-[22px] font-bold leading-7 tracking-tight">{title}</h2>
      <p className="mt-1 max-w-md text-pretty text-[15px] text-muted-foreground">{hint}</p>
      {children}
    </div>
  );
}

/** Встречи в корзине: удалённые человеком или проверкой моделью, 30 дней можно вернуть (meeting-trash.ts). */
function useTrashed(): TrashedMeeting[] {
  const [list, setList] = useState<TrashedMeeting[]>(() => trashedMeetings());
  useEffect(() => {
    setList(trashedMeetings());
    return onTrashChange(() => setList(trashedMeetings()));
  }, []);
  return list;
}

/** Подтверждение окончательного удаления: одна встреча или вся корзина. */
function EraseDialog({ title, hint, onConfirm, onClose }: { title: string; hint: string; onConfirm: () => Promise<void>; onClose: () => void }) {
  useLang();
  const [busy, setBusy] = useState(false);
  const confirm = async () => {
    setBusy(true);
    try {
      await onConfirm();
      onClose();
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(v) => !v && !busy && onClose()}>
      <DialogContent>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{hint}</DialogDescription>
        <DialogFooter>
          <Button variant="outline" size="main" onClick={onClose} disabled={busy}>
            {t('cancel')}
          </Button>
          <Button variant="destructive" size="main" onClick={() => void confirm()} disabled={busy}>
            {busy ? <Spinner tone="inherit" /> : <Trash />}
            {t('deleteForever')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Фильтр «Корзина»: удалённые встречи, срок, «Восстановить» и «Удалить насовсем»; сверху «Очистить корзину». */
function TrashPanel({ items, onRestored }: { items: TrashedMeeting[]; onRestored: () => void }) {
  useLang();
  const [busy, setBusy] = useState<string | null>(null);
  const [erase, setErase] = useState<TrashedMeeting | 'all' | null>(null);
  const restore = async (m: TrashedMeeting) => {
    setBusy(m.id);
    try {
      await restoreMeeting(m.id);
      onRestored();
      notifyRestored({ id: m.id, title: m.title });
    } catch (error) {
      shadeToast.error(t('restoreFailed'), { description: String(error) });
    } finally {
      setBusy(null);
    }
  };
  const eraseOne = async (m: TrashedMeeting) => {
    try {
      await deleteForever(m.id);
      shadeToast.success(t('deletedForever'), { description: displayTitleBrief(m.title) });
    } catch (error) {
      shadeToast.error(t('deleteFailed'), { description: String(error) });
      throw error;
    }
  };
  const eraseAll = async () => {
    const n = await emptyTrash();
    shadeToast.success(t('trashEmptied'), { description: n ? tp('recordsCount', n) : undefined });
  };
  if (items.length === 0) {
    return (
      <EmptyFilter title={t('trashEmpty')} hint={tDays('trashPanelHint')} icon={Trash} />
    );
  }
  return (
    <section aria-label={t('filterTrash')}>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <p className="min-w-0 flex-1 text-sm text-muted-foreground">{tDays('trashPanelHint')}</p>
        <Button variant="ghost" className="-mr-2 shrink-0 text-muted-foreground hover:text-destructive-ink" onClick={() => setErase('all')}>
          <Trash />
          {t('emptyTrash')}
        </Button>
      </div>
      {/* -ml-2: значок строки на линии заголовка, подложка выступает на внутренний отступ строки (8 px) */}
      <ul className="-ml-2 flex flex-col gap-1">
        {items.map((m) => {
          const left = tf('trashDaysLeft', { n: daysLeft(m) });
          return (
            <li key={m.id} className="flex min-h-[64px] items-center gap-3 rounded-nested p-2">
              <span className="flex size-12 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground" aria-hidden>
                <Trash className="size-5" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-base font-medium" title={displayTitle(m.title)}>
                  {displayTitle(m.title)}
                </span>
                <span className="block text-sm text-muted-foreground">
                  {m.trashedFolder === null ? `${t('trashFileStayed')} · ${left}` : left.charAt(0).toUpperCase() + left.slice(1)}
                </span>
              </span>
              <Button variant="secondary" className="shrink-0" onClick={() => void restore(m)} disabled={busy !== null}>
                {busy === m.id ? <Spinner tone="inherit" /> : <ArrowCounterClockwise />}
                {t('restore')}
              </Button>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="size-12 shrink-0 rounded-full text-muted-foreground"
                    onClick={() => setErase(m)}
                    disabled={busy !== null}
                    aria-label={`${t('deleteForever')}: ${displayTitle(m.title)}`}
                  >
                    <Trash />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{t('deleteForever')}</TooltipContent>
              </Tooltip>
            </li>
          );
        })}
      </ul>
      {erase === 'all' && (
        <EraseDialog title={t('emptyTrashTitle')} hint={t('emptyTrashHint')} onConfirm={eraseAll} onClose={() => setErase(null)} />
      )}
      {erase && erase !== 'all' && (
        <EraseDialog
          title={t('deleteForeverTitle')}
          hint={`${quotedName(displayTitle(erase.title))}. ${t('deleteForeverHint')}`}
          onConfirm={() => eraseOne(erase)}
          onClose={() => setErase(null)}
        />
      )}
    </section>
  );
}

type Filter = 'all' | 'summary' | 'trash';
/** Числа с прошлого показа списка: вернулись со страницы встречи - чипы сразу с ними, без пустого кадра. */
let lastCounts: Partial<Record<Filter, number>> = {};

/** Чипы-фильтры таблетками: выбранный Mikado (роль «выделение»), счётчик серым. */
function FilterChips({ value, onChange, counts }: { value: Filter; onChange: (f: Filter) => void; counts: Partial<Record<Filter, number>> }) {
  useLang();
  const items: Array<{ id: Filter; label: string }> = [
    { id: 'all', label: t('filterAll') },
    { id: 'summary', label: t('filterSummary') },
    { id: 'trash', label: t('filterTrash') },
  ];
  return (
    <div role="radiogroup" aria-label={t('filtersLabel')} className="flex flex-wrap gap-2">
      {items.map(({ id, label }) => {
        const active = value === id;
        const n = counts[id];
        return (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => onChange(id)}
            className={cn(
              // Рамка 2 px у всех чипов (у невыбранных прозрачная): при выборе размер не прыгает
              'flex h-10 items-center gap-2 rounded-full border-2 px-4 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
              // Выбранный фильтр: рамка Mikado 2 px и лёгкое стекло внутри (.shade-chip-on), без сплошной заливки:
              // это выбор, а не главное действие
              active ? 'shade-chip-on border-primary text-foreground' : 'border-transparent bg-muted text-foreground hover:bg-input',
            )}
          >
            {label}
            {n !== undefined && <span className={cn('tabular', 'text-muted-foreground')}>{n}</span>}
          </button>
        );
      })}
    </div>
  );
}

/** Однократный вопрос при первом запуске новой версии: удалить старые пустые записи. */
function EmptyCleanupDialog({ meetings, onDone }: { meetings: MeetingListItem[]; onDone: () => void }) {
  useLang();
  const [busy, setBusy] = useState(false);
  const n = meetings.length;
  const remove = async () => {
    setBusy(true);
    let failed = 0;
    for (const m of meetings) {
      try {
        await deleteMeeting(m.id);
      } catch {
        failed++;
      }
    }
    setBusy(false);
    setEmptyCleanupAsked();
    if (failed) shadeToast.error(t('deleteFailed'), { description: tp('recordsDeleteFailed', failed) });
    onDone();
  };
  const keep = () => {
    setEmptyCleanupAsked();
    onDone();
  };
  return (
    <Dialog open onOpenChange={(v) => !v && keep()}>
      <DialogContent>
        <DialogTitle>
          {tp('emptyCleanupAsk', n)}
        </DialogTitle>
        <DialogDescription>
          {tDays(n === 1 ? 'emptyCleanupHintOne' : 'emptyCleanupHintMany')}
        </DialogDescription>
        <DialogFooter>
          <Button variant="outline" size="main" onClick={keep} disabled={busy}>
            {t('emptyCleanupKeep')}
          </Button>
          <Button variant="destructive" size="main" onClick={() => void remove()} disabled={busy}>
            {busy ? <Spinner tone="inherit" /> : <Trash />}
            {t('delete')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const GROUP_LABEL = { today: 'groupToday', yesterday: 'groupYesterday', week: 'groupWeek', earlier: 'groupEarlier' } as const;

interface HomeViewProps {
  /** Обработка после «Остановить»: строка новой встречи со спиннером (recording-controls.tsx). */
  finish: FinishState | null;
  onStart: () => void;
  blocker: StartBlocker | null;
  onDismissBlocker: () => void;
  startError: string | null;
  /** Запись идёт, а человек вернулся к списку: внизу капсула, а не кнопка. */
  recording: boolean;
}

function HomeView({ finish, onStart, blocker, onDismissBlocker, startError, recording }: HomeViewProps) {
  useLang();
  const { meetings: sidebarMeetings, setMeetings } = useSidebar();
  const { state, setState, reload } = useMeetingsList(sidebarMeetings);
  const [toDelete, setToDelete] = useState<MeetingListItem | null>(null);
  const [cleanupClosed, setCleanupClosed] = useState(false);

  const patch = (fn: (list: MeetingListItem[]) => MeetingListItem[]) =>
    setState((prev) => (prev.kind === 'ready' ? { kind: 'ready', meetings: fn(prev.meetings) } : prev));
  // Название придумано в фоне (после «Остановить», по итогам, массовым действием): строка меняет
  // только текст названия, мета и высота те же, список не перечитывается
  useEffect(
    () => onTitleSet((id, title) => setState((prev) => (prev.kind === 'ready' ? { kind: 'ready', meetings: prev.meetings.map((x) => (x.id === id ? { ...x, title } : x)) } : prev))),
    [setState],
  );

  const rename = async (m: MeetingListItem, title: string) => {
    try {
      await renameMeeting(m.id, title);
      patch((list) => list.map((x) => (x.id === m.id ? { ...x, title } : x)));
      setMeetings(sidebarMeetings.map((x) => (x.id === m.id ? { ...x, title } : x)));
      shadeToast.success(t('renamed'));
    } catch (error) {
      shadeToast.error(t('renameFailed'), { description: String(error) });
      throw error;
    }
  };

  const remove = async () => {
    if (!toDelete) return;
    try {
      await deleteMeeting(toDelete.id);
      patch((list) => list.filter((x) => x.id !== toDelete.id));
      setMeetings(sidebarMeetings.filter((x) => x.id !== toDelete.id));
      setToDelete(null);
      toastTrashed(toDelete.id, toDelete.title);
    } catch (error) {
      shadeToast.error(t('deleteFailed'), { description: String(error) });
    }
  };

  const openFolder = (m: MeetingListItem) =>
    void openMeetingFolder(m.id).catch((error) => shadeToast.error(t('openFolderFailed'), { description: String(error) }));
  const { openImportDialog } = useImportDialog();
  const { betaFeatures } = useConfig();
  const [query, setQuery] = useState('');
  // Поиск кнопкой с лупой в шапке: по нажатию поле выезжает влево, лупа становится крестиком
  const inputRef = useRef<HTMLInputElement>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  useEffect(() => {
    if (searchOpen) inputRef.current?.focus();
  }, [searchOpen]);
  const closeSearch = () => {
    // Снимаем фокус: иначе свёрнутая кнопка осталась бы с обводкой фокуса
    inputRef.current?.blur();
    setSearchOpen(false);
    setQuery('');
  };
  const [chosenFilter, setFilter] = useState<Filter>('all');
  const trashed = useTrashed();

  // Раздела «Не распознано» нет: встреча без текста не создаётся (recording-outcome.tsx),
  // все встречи в одном списке. Старые записи без единой реплики тоже в списке; про них
  // один раз спрашиваем «Удалить пустые записи?» (в корзину)
  const groups = useMemo(() => {
    if (state.kind !== 'ready') return { main: [], legacyEmpty: [] };
    return { main: state.meetings, legacyEmpty: state.meetings.filter((m) => !isKept(m) && m.transcriptCount === 0) };
  }, [state]);

  // Пока встреч нет ни в списке, ни в корзине, чипов и поиска нет (lib/home-start.ts)
  const homeState = { ready: state.kind === 'ready', meetings: groups.main.length, trashed: trashed.length };
  const bare = nothingYet(homeState);
  const filter = activeFilter(chosenFilter, 'all', homeState);

  // Поиск: по названию в базе, по тому, что видно в списке, и по тексту реплик.
  // Тексты уже прочитаны для подробностей строк; пока читаются, ищем по тому, что есть
  const search = useMemo(() => {
    const q = normalizeForSearch(query.trim());
    if (!q) return null;
    const matches = new Map<string, TranscriptMatch>();
    const found = groups.main.filter((m) => {
      const inTitle = normalizeForSearch(m.title).includes(q) || normalizeForSearch(shownTitle(m.title, m.details?.contentTitle)).includes(q);
      const inText = findInTranscript(cachedLines(m.id), query);
      if (inText) matches.set(m.id, inText);
      return inTitle || inText !== null;
    });
    const pending = groups.main.filter((m) => !m.details).length;
    return { found, matches, pending, total: groups.main.length };
  }, [groups, query]);
  const withSummary = (m: MeetingListItem) => m.hasSummary === true;
  const filtered = (search ? search.found : groups.main).filter((m) => filter !== 'summary' || withSummary(m));

  // Без поиска список по группам дат: сегодня, вчера, на этой неделе, раньше
  const dated = useMemo(() => {
    const order: DateGroup[] = ['today', 'yesterday', 'week', 'earlier'];
    const time = (m: MeetingListItem) => (m.created_at ? new Date(m.created_at).getTime() || 0 : 0);
    const sorted = [...groups.main].filter((m) => filter !== 'summary' || m.hasSummary).sort((a, b) => time(b) - time(a));
    return order
      .map((g) => ({ group: g, items: sorted.filter((m) => dateGroup(m.created_at) === g) }))
      .filter((x) => x.items.length > 0);
  }, [groups, filter]);

  // Встреча ещё обрабатывается: строка со спиннером первой в «Сегодня», пока в списке нет
  // сохранённой встречи. Отбракованная запись строки не получает (карточка у кнопки записи)
  const listIds = state.kind === 'ready' ? state.meetings : [];
  const pending =
    finish !== null && !search && filter === 'all' && (finish.stage !== 'saved' || (finish.meetingId !== null && !listIds.some((m) => m.id === finish.meetingId)));
  const shownGroups = pending && !dated.some((g) => g.group === 'today') ? [{ group: 'today' as DateGroup, items: [] as MeetingListItem[] }, ...dated] : dated;

  const askCleanup = state.kind === 'ready' && !cleanupClosed && !marksSnapshot().emptyCleanupAsked && groups.legacyEmpty.length > 0;
  const listFilter = filter === 'all' || filter === 'summary';
  const showSearch = listFilter && state.kind !== 'error' && (state.kind !== 'ready' || groups.main.length > 0);
  const counts: Partial<Record<Filter, number>> =
    state.kind === 'ready'
      ? {
          all: groups.main.length,
          summary: groups.main.filter((m) => m.hasSummary).length,
          trash: trashed.length,
        }
      : lastCounts;
  useEffect(() => {
    if (state.kind === 'ready') lastCounts = counts;
  });

  // Шапка в плитке списка (как в Я.Музыке): заголовок 36/40 с подписью, справа поиск и импорт круглыми
  // кнопками, ниже чипы-фильтры. Поле поиска выезжает влево, лупа становится крестиком, чипы на месте;
  // Esc и крестик сворачивают и очищают, пустое поле сворачивается при потере фокуса. Запись в капсуле внизу (RecordDock)
  // Шапка как large title: в полосе поиск и импорт, большой заголовок с подписью и чипы-фильтры
  // прокручиваются со списком; при прокрутке в полосе остаётся «Встречи» (Page)
  const actions = (
    <>
        {showSearch && (
          // Поиск: поле выезжает влево отдельной таблеткой, а сама кнопка остаётся на месте,
          // и лупа в ней превращается в крестик «Закрыть поиск» (как в Finder и Музыке на macOS).
          // Анимируется ширина поля, остальное не двигается. Обводка фокуса внутри поля:
          // снаружи её срезала бы шапка
          <>
            <div className={cn('shade-search-field h-14 overflow-hidden rounded-full bg-secondary', searchOpen && 'is-open')}>
              <input
                ref={inputRef}
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => e.key === 'Escape' && closeSearch()}
                onBlur={() => !query && setSearchOpen(false)}
                placeholder={t('searchShort')}
                aria-label={t('searchMeetings')}
                tabIndex={searchOpen ? 0 : -1}
                disabled={state.kind !== 'ready'}
                className="h-full w-full bg-transparent px-5 text-[15px] outline-none placeholder:text-muted-foreground"
              />
            </div>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="secondary"
                  size="icon"
                  className={cn('shade-search-toggle relative size-14 [&_svg]:size-5', searchOpen && 'is-open', query && !searchOpen && 'has-query')}
                  // Не отдаём фокус при нажатии: иначе пустое поле свернётся раньше клика
                  onMouseDown={(e) => searchOpen && e.preventDefault()}
                  onClick={() => (searchOpen ? closeSearch() : setSearchOpen(true))}
                  aria-label={searchOpen ? t('closeSearch') : t('searchMeetings')}
                  aria-expanded={searchOpen}
                >
                  {/* Лупа bold (залитая рисуется сплошным диском) и крестик XIcon одной толщины линии ICON_LINE */}
                  <MagnifyingGlass weight="bold" className="shade-search-icon-find absolute" />
                  <XIcon className="shade-search-icon-close absolute" />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom">{searchOpen ? t('closeSearch') : t('searchMeetings')}</TooltipContent>
            </Tooltip>
          </>
        )}
        {betaFeatures.importAndRetranscribe && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button variant="secondary" size="icon" className="size-14 [&_svg]:size-5" onClick={() => openImportDialog()} aria-label={t('importAudio')}>
                <ImportIcon />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom">{t('importAudio')}</TooltipContent>
          </Tooltip>
        )}
    </>
  );
  const hero = (
    <>
      <h1 className="text-[36px] font-bold leading-10 tracking-tight">{t('homeTitle')}</h1>
      {/* Пока встреч нет, где они хранятся, говорит фраза над кнопкой записи */}
      {!bare && <p className="mt-1 line-clamp-2 text-pretty text-sm text-muted-foreground">{t('homeSubtitle')}</p>}
    {state.kind !== 'error' && !bare && (
      <div className="mt-5">
        <FilterChips value={filter} onChange={setFilter} counts={counts} />
      </div>
    )}
    </>
  );

  return (
    <Page title={t('homeTitle')} actions={actions} hero={hero}>
      {blocker && <StartBlockerPanel blocker={blocker} onRetry={onStart} onClose={onDismissBlocker} />}
      {!blocker && startError && (
        <Alert variant="destructive">
          <Warning />
          <div>
            <AlertTitle>{t('startFailed')}</AlertTitle>
            <AlertDescription>
              <p>{friendlyError(startError, t('startFailedHint')).message}</p>
              <ErrorDetails raw={startError} />
            </AlertDescription>
          </div>
        </Alert>
      )}

      {state.kind === 'error' ? (
        // Над ней может стоять «Запись не началась»: между карточками зазор плиток
        <Alert variant="destructive" className={cn((blocker || startError) && 'mt-2')}>
          <Warning />
          <div>
            <AlertTitle>{t('meetingsError')}</AlertTitle>
            <AlertDescription>
              <p>{state.error.message}</p>
              <div className="mt-4 flex flex-wrap items-center gap-3">
                <Button variant="outline" size="main" className={ALERT_SECONDARY} onClick={() => void reload()}>
                  <ArrowClockwise />
                  {t('retry')}
                </Button>
                <ErrorDetails raw={state.error.raw} />
              </div>
            </AlertDescription>
          </div>
        </Alert>
      ) : (
        <div className={blocker || startError ? 'mt-2' : ''}>
          {/* Список в той же плитке под шапкой: строки встреч без вложенных карточек.
              @container: от 1100 px ширины списка строки в две колонки */}
          <section aria-label={t('meetingsList')} className="@container">
          {filter === 'trash' && <TrashPanel items={trashed} onRestored={() => void reload()} />}
          {listFilter && (<>
          {state.kind === 'loading' && (
            <div className="-ml-2 space-y-1" role="status" aria-busy="true" aria-label={t('loading')}>
              {/* Та же геометрия, что у MeetingRow: иконка 20 px, две строки, шеврон; без скачка.
                  Строки загораются волной сверху вниз (.shade-skeleton-wave) */}
              {[0, 1, 2, 3].map((i) => (
                <div
                  key={i}
                  className="shade-skeleton-wave flex min-h-[64px] items-center gap-3 rounded-nested p-2"
                  style={{ ['--wave-delay' as string]: `${i * 0.18}s` }}
                >
                  <Skeleton className="size-12 shrink-0 rounded-full" />
                  <div className="flex-1 space-y-2">
                    <Skeleton className="h-4 w-2/3 rounded-lg" />
                    <Skeleton className="h-3.5 w-1/3 rounded-lg" />
                  </div>
                  <span className="size-4 shrink-0" />
                </div>
              ))}
            </div>
          )}

          {state.kind === 'ready' && groups.main.length === 0 && !pending && (
            <EmptyFilter title={t('noMeetings')} hint={t(emptyHint(recording))} start={bare ? (blocker || startError ? 'under-alert' : 'alone') : undefined} />
          )}
          {state.kind === 'ready' && filter === 'summary' && !search && groups.main.length > 0 && dated.length === 0 && (
            <EmptyFilter title={t('noSummaries')} hint={t('noSummariesHint')} icon={Sparkle} />
          )}

          {state.kind === 'ready' && search && groups.main.length > 0 && filtered.length === 0 && search.pending === 0 && (
            <div className="flex flex-col items-start py-10">
              <span className="flex size-12 items-center justify-center rounded-full bg-muted text-muted-foreground" aria-hidden>
                <MagnifyingGlass weight="bold" className="size-5" />
              </span>
              <h2 className="mt-4 text-[22px] font-bold leading-7 tracking-tight">{t('nothingFound')}</h2>
              <p className="mt-1 text-[15px] text-muted-foreground">{t('nothingFoundHint')}</p>
            </div>
          )}

          {search && search.pending > 0 && (
            <p className="pb-2 text-sm text-muted-foreground" role="status">
              <Spinner size={16} className="mr-2 inline-block align-[-3px]" />
              {t('searchProgress')} {tf('searchProgressOf', { done: search.total - search.pending, total: search.total })}
            </p>
          )}

          {search && filtered.length > 0 && (
            <ul className="-ml-2 grid grid-cols-1 gap-x-6 gap-y-1 @[1100px]:grid-cols-2" aria-label={t('meetingsList')}>
              {filtered.map((m) => (
                <MeetingRow
                  key={m.id}
                  meeting={m}
                  match={search.matches.get(m.id) ?? null}
                  onRename={(title) => rename(m, title)}
                  onDelete={() => setToDelete(m)}
                  onOpenFolder={() => openFolder(m)}
                />
              ))}
            </ul>
          )}

          {!search &&
            (state.kind === 'ready' ? shownGroups : []).map(({ group, items }) => (
              <section key={group} aria-labelledby={`shade-group-${group}`} className="mt-5 first:mt-1">
                {/* Заголовок группы обычным текстом, не капсом */}
                <h2 id={`shade-group-${group}`} className="pb-2 text-sm font-medium text-muted-foreground">
                  {t(GROUP_LABEL[group])}
                </h2>
                {/* -ml-2: значки строк на одной линии с заголовком, фильтрами и заголовками групп */}
                <ul className="-ml-2 grid grid-cols-1 gap-x-6 gap-y-1 @[1100px]:grid-cols-2">
                  {group === 'today' && pending && <PendingRow name={finish?.title ?? sessionStorage.getItem('last_recording_meeting_name')} done={finish?.stage === 'saved'} />}
                  {items.map((m) => (
                    <MeetingRow
                      key={m.id}
                      meeting={m}
                      timeOnly={group === 'today' || group === 'yesterday'}
                      onRename={(title) => rename(m, title)}
                      onDelete={() => setToDelete(m)}
                      onOpenFolder={() => openFolder(m)}
                    />
                  ))}
                </ul>
              </section>
            ))}
          </>)}
          </section>
        </div>
      )}
      <DeleteMeetingDialog
        open={toDelete !== null}
        onOpenChange={(open) => !open && setToDelete(null)}
        title={toDelete ? shownTitle(toDelete.title, toDelete.details?.contentTitle) : undefined}
        onConfirm={remove}
      />
      {askCleanup && (
        <EmptyCleanupDialog
          meetings={groups.legacyEmpty}
          onDone={() => {
            setCleanupClosed(true);
            void reload();
          }}
        />
      )}
    </Page>
  );
}

function HomeContent() {
  const rec = useRecordingControls();
  const params = useSearchParams()!;
  // Встреча открывается здесь же, по ?id= (open-meeting.ts, in-place-router.tsx)
  const meetingId = params.get('id');
  // Во время записи главная показывает транскрипт; «Назад» переключает на список, запись идёт дальше.
  // После «Остановить» сразу список: экрана обработки нет, шаг показывают строка и карточка
  if (rec.isRecording && rec.view === 'recording') {
    return (
      <RecordingView
        isPaused={rec.isPaused}
        duration={rec.duration}
        live={rec.live}
        onBack={() => rec.setView('list')}
        onStop={rec.stop}
      />
    );
  }
  if (meetingId) return <MeetingDetails key={meetingId} />;
  // Настройки тоже здесь, по ?view=settings (in-place-router.tsx): отдельная страница в Tauri зависала
  if (params.get('view') === 'settings') return <ShadeSettings />;
  return <HomeView finish={previewFinish(params) ?? rec.finish} onStart={() => void rec.startAnywhere()} blocker={rec.blocker} onDismissBlocker={rec.dismissBlocker} startError={rec.startError} recording={rec.isRecording} />;
}

export default function Home() {
  // useSearchParams в статической выгрузке требует границу Suspense
  return (
    <Suspense fallback={null}>
      <HomeContent />
    </Suspense>
  );
}
