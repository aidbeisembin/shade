// Обновление Shade: светло-лаймовый значок в боковой колонке, пока новая версия ждёт, и карточка в стопке
// уведомлений по нажатию (решение владельца 25.12.2026; раньше карточка вставала сверху и закрывала
// заголовок страницы). Во время записи нет ни значка, ни карточки. Когда версия готова и что делает
// «Обновить»: lib/updates.ts. Значок остаётся и после крестика: крестик закрывает только карточку.
'use client';

import { useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import { UpdateCard, isShownUpdate, type ShownUpdate } from '@/shade/components/UpdateCard';
import { Spinner } from '@/shade/components/ui/spinner';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/shade/components/ui/tooltip';
import { UpdateIcon } from '@/shade/components/icons';
import { NOTICE_LINE } from '@/shade/components/ui/notice';
import { corner } from '@/shade/lib/corner';
import { useLang } from '@/shade/lib/lang';
import { shadeToast } from '@/shade/lib/toasts';
import { previewUpdate, scheduleChecks, updateController, useUpdatePhase, type UpdatePhase } from '@/shade/lib/updates';
import { t } from '@/shade/strings';

const CARD_ID = 'update';

/** Что показать: готовая, ставится, не получилось; null - ничего (и во время записи). */
function useShownUpdate(): ShownUpdate | null {
  const pathname = usePathname();
  const { phase, visible } = useUpdatePhase(updateController());
  // Разработка: ?update=ready|installing|failed
  const [preview, setPreview] = useState<UpdatePhase | null>(null);
  useEffect(() => setPreview(previewUpdate(new URLSearchParams(window.location.search))), [pathname]);
  const shown = preview ?? (visible ? phase : null);
  return shown && isShownUpdate(shown) ? shown : null;
}

/** Карточка в стопке следит за ходом сама: «Обновить» → «Обновляю…» → «Не получилось обновить». */
function LiveUpdateCard({ dismiss }: { dismiss: () => void }) {
  const phase = useShownUpdate();
  if (!phase) return null;
  const close = () => {
    dismiss();
    // «Не получилось» прочитано: значок уходит до следующей проверки
    if (phase.kind === 'failed') updateController().dismiss();
  };
  return <UpdateCard phase={phase} onUpdate={() => void updateController().install()} onClose={close} />;
}

export function openUpdateCard(): void {
  corner.show({ id: CARD_ID, timeout: null, view: { title: '', render: ({ dismiss }) => <LiveUpdateCard dismiss={dismiss} /> } });
}

/** Проверки по расписанию, запрос из трея и уборка карточки. Один раз на приложение (RecordDock). */
export function useUpdateFlow(isRecording: boolean): void {
  const updates = updateController();
  const shown = useShownUpdate();
  useEffect(() => updates.setRecording(isRecording), [updates, isRecording]);
  useEffect(() => scheduleChecks(() => void updates.check()), [updates]);
  // Показывать нечего (идёт запись, отказ прочитан): карточка уходит вместе со значком
  const nothing = shown === null || isRecording;
  useEffect(() => {
    if (nothing) corner.dismiss(CARD_ID);
  }, [nothing]);
  // «Проверить обновления» в меню трея: явный вопрос, поэтому ответ виден всегда
  useEffect(() => {
    const onTray = () =>
      void updates.check().then((r) => {
        if (r === 'ready') openUpdateCard();
        else if (r === 'none') shadeToast(t('updateLatest'));
        else if (r === 'skipped') shadeToast.error(t('updateCheckFailed'));
      });
    window.addEventListener('check-updates-from-tray', onTray);
    return () => window.removeEventListener('check-updates-from-tray', onTray);
  }, [updates]);
}

/** Значок в боковой колонке: светло-лаймовый круг с тем же знаком, что в карточке; во время установки крутилка. */
export function UpdateButton({ isRecording }: { isRecording: boolean }) {
  useLang();
  const shown = useShownUpdate();
  if (!shown || isRecording) return null;
  const installing = shown.kind === 'installing';
  const label = t(installing ? 'updateInstalling' : shown.kind === 'failed' ? 'updateFailed' : 'updateAvailable');
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          onClick={openUpdateCard}
          aria-label={label}
          data-shade-update-button={shown.kind}
          className="shade-update-in flex size-10 items-center justify-center rounded-full bg-[hsl(var(--badge))] text-[hsl(var(--badge-ink))] transition-transform hover:scale-105 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card active:scale-95"
        >
          {installing ? <Spinner tone="inherit" /> : <UpdateIcon line={NOTICE_LINE} className="size-5" />}
        </button>
      </TooltipTrigger>
      <TooltipContent side="right">{label}</TooltipContent>
    </Tooltip>
  );
}
