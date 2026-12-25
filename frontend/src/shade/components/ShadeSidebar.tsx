// Сайдбар Shade: узкая плитка 72 px. Сверху знак Shade: логотип 48 px,
// по 12 px от краёв, ведёт к списку встреч (вкладка одна, отдельного пункта
// «Встречи» нет). Пока идёт запись, а человек ушёл со списка, ниже кнопка с красной
// точкой записи: путь к «Остановить». Внизу «Настройки» (выбранный раздел тёмно-серой
// таблеткой, --nav-active), «Локально» и переключатель темы таблеткой.
//
// Кнопки окна macOS стоят в отдельной полосе окна над плитками (WindowBar), поэтому
// своего места под них в сайдбаре нет.
'use client';

import { Suspense, useEffect } from 'react';
import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import { GearSix } from '@phosphor-icons/react';
import { ThemeSwitcher } from './ThemeSwitcher';
import { BRAND_MARK_SRC } from './BrandMark';
import { PrivacyChip } from './PrivacyChip';
import { UpdateButton } from './UpdateNotice';
import { Skeleton } from './ui/skeleton';
import { markTitlebarOverlay } from '@/shade/lib/window-theme';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/shade/components/ui/tooltip';
import { usePrivacy } from '@/shade/lib/privacy';
import { formatTimer } from '@/shade/lib/format';
import { cn } from '@/shade/lib/utils';
import { t, type StringKey } from '@/shade/strings';
import { useRecordingState } from '@/contexts/RecordingStateContext';
import { useRecordingControls } from '@/shade/lib/recording-controls';
import { useLang } from '@/shade/lib/lang';

type NavItem = { label: StringKey; href: string; icon: typeof GearSix; match: (p: string) => boolean };

const SETTINGS: NavItem = { label: 'navSettings', href: '/settings', icon: GearSix, match: (p) => p.startsWith('/settings') };

/** Раздел сайдбара: выбранный тёмно-серой таблеткой, остальные серой иконкой. */
function NavLink({ item, pathname }: { item: NavItem; pathname: string }) {
  useLang();
  const active = item.match(pathname);
  const Icon = item.icon;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Link
          href={item.href}
          aria-label={t(item.label)}
          aria-current={active ? 'page' : undefined}
          className={cn(
            SIDEBAR_BUTTON,
            active ? 'bg-nav-active text-nav-active-foreground' : 'shade-icon-btn-ghost text-muted-foreground',
          )}
        >
          <Icon className="size-5" aria-hidden />
        </Link>
      </TooltipTrigger>
      <TooltipContent side="right">{t(item.label)}</TooltipContent>
    </Tooltip>
  );
}

/** «Настройки»: открываются на главной по ?view=settings (in-place-router.tsx), выбранность по параметру. */
function SettingsNav({ pathname }: { pathname: string }) {
  const params = useSearchParams();
  return <NavLink item={SETTINGS} pathname={params.get('view') === 'settings' ? '/settings' : pathname} />;
}

/** Круглая кнопка сайдбара 48 px. */
export const SIDEBAR_BUTTON =
  'flex size-12 items-center justify-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

/** Запись идёт, а пользователь ушёл с главной: кнопка с красной точкой записи ведёт к «Остановить». */
function RecordingLink({ pathname }: { pathname: string }) {
  useLang();
  const rec = useRecordingState();
  if (!rec.isRecording || pathname === '/') return null;
  const seconds = rec.activeDuration ?? rec.recordingDuration ?? 0;
  const label = `${rec.isPaused ? t('paused') : t('recording')}, ${formatTimer(seconds)}`;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Link href="/" aria-label={label} className={cn(SIDEBAR_BUTTON, 'shade-icon-btn')}>
          <span className={cn('size-3 rounded-full', rec.isPaused ? 'bg-foreground/40' : 'shade-dock-dot shade-record-dot')} aria-hidden />
        </Link>
      </TooltipTrigger>
      <TooltipContent side="right">{label}</TooltipContent>
    </Tooltip>
  );
}

/** Знак Shade: логотип, ведёт к списку встреч (и с экрана записи, и со встречи). */
function BrandLink() {
  useLang();
  const c = useRecordingControls();
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Link
          href="/"
          aria-label={`${t('appName')}: ${t('navMeetings')}`}
          onClick={() => c.setView('list')}
          // 48 px, как остальные кнопки сайдбара: по 12 px от краёв (72 px) и сверху; радиус 12 = 24 у сайдбара минус 12 (концентрично)
          className="block size-12 overflow-hidden rounded-[12px] transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          {/* eslint-disable-next-line @next/next/no-img-element -- статическая выгрузка без оптимизатора изображений */}
          <img src={BRAND_MARK_SRC} width={48} height={48} alt="" draggable={false} className="size-12" />
        </Link>
      </TooltipTrigger>
      <TooltipContent side="right">{t('navMeetings')}</TooltipContent>
    </Tooltip>
  );
}

export function ShadeSidebar() {
  useLang();
  const pathname = usePathname() ?? '/';
  const { privacy, loading: privacyLoading } = usePrivacy();
  const { isRecording } = useRecordingState();
  // Страховка к скрипту в <head> (theme.ts): класс полосы окна macOS (WindowBar)
  useEffect(() => markTitlebarOverlay(), []);

  return (
    <aside className="flex h-full w-[72px] shrink-0 flex-col items-center rounded-frame bg-card py-3">
      <nav className="flex flex-1 flex-col items-center gap-2" aria-label={t('navMain')}>
        <BrandLink />
        <RecordingLink pathname={pathname} />
        {/* Внизу: значок обновления (когда оно есть) и настройки, над приватностью */}
        <div className="mt-auto flex flex-col items-center gap-2">
          <UpdateButton isRecording={isRecording} />
          {/* useSearchParams в статической выгрузке требует границу Suspense */}
          <Suspense fallback={<NavLink item={SETTINGS} pathname={pathname} />}>
            <SettingsNav pathname={pathname} />
          </Suspense>
        </div>
      </nav>

      <div className="mt-3 flex flex-col items-center gap-3">
        {/* Пока провайдеры не прочитаны, не «Неизвестно», а скелетон знака */}
        {privacyLoading ? <Skeleton className="size-12 rounded-full" /> : <PrivacyChip privacy={privacy} compact />}
        <ThemeSwitcher />
      </div>
    </aside>
  );
}
