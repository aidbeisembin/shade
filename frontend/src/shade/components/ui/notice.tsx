// Одно устройство сообщения на весь Shade (docs/ui/notifications.md, «Устройство карточки»):
// карточки дока (итог записи, проблемы микрофона, подсказки над капсулой) и стопки (CornerStack)
// рисует только Notice. Одна строка:
//   [круг 36 px со значком] [заголовок / подпись в одну строку] [действия] [крестик 36 px]
// Загрузка с известным размером: под подписью полоса (percent).
// Сплошная подложка, радиус плитки, внутри 14 px. Значок по смыслу (NoticeGlyph): готово - галочка,
// сведения - «i», проблема - треугольник, в процессе - крутилка, восстановление - часы,
// обновление - две стрелки по кругу. Подпись одна строка: длину держит текст (strings.test.ts),
// длинная ошибка ядра обрезается многоточием, целиком в подсказке. Действие - серая капсула
// (NOTICE_SECONDARY): лайм только у кнопки записи и «Отправить» в форме отзыва.
// Ошибки role="alert", остальное role="status"; фокус карточка не забирает.
// Угол уже CORNER_WIDTH (место справа от кнопки записи): действие переходит под текст второй
// строкой, крестик справа сверху (@container shade-corner в globals.css).
'use client';

import * as React from 'react';
import { CloseButton } from '@/shade/components/ui/close-button';
import { Spinner } from '@/shade/components/ui/spinner';
import { Button } from '@/shade/components/ui/button';
import type { NoticeAction, NoticeIconKind } from '@/shade/lib/corner';
import { cn } from '@/shade/lib/utils';
import { CheckIcon, InfoIcon, RecoveryIcon, UpdateIcon, WarningIcon } from '@/shade/components/icons';

/** Высота круга, кнопки действия и крестика: одна линия, 36 px. */
export const NOTICE_ACTION = 'h-9';

/** Линия знака тоньше общей (ICON_LINE): рядом с текстом 15/500 полная толщина читалась жирнее букв. */
export const NOTICE_LINE = 16;

/** Вторичная кнопка-капсула: та же подложка, что у круга знака и крестика (--glass-btn), видна на стекле в обеих темах. */
export const NOTICE_SECONDARY = `${NOTICE_ACTION} rounded-full px-3.5 text-[13px] font-medium bg-[hsl(var(--foreground)/var(--glass-btn))] hover:bg-[hsl(var(--foreground)/var(--glass-btn-hover))]`;

/** Заголовок: 15 px средней жирности, одна строка. Уведомление тише содержимого страницы. */
export const NOTICE_TITLE = 'truncate text-[15px] font-medium leading-5';

/** Подпись: 13 px, одна строка, многоточие только у текста ошибки ядра. */
export const NOTICE_HINT = 'truncate text-[13px] leading-[18px] text-muted-foreground';

/** Внутренний отступ карточки (одинаковый в доке и стопке). */
export const NOTICE_PAD = 'p-3.5';

export type NoticeTone = 'neutral' | 'ok' | 'error';

// Подложка знака та же, что у крестика (тон текста на --glass-btn), чтобы круги слева и справа были одним тоном.
const MARK_BG = 'bg-[hsl(var(--foreground)/var(--glass-btn))]';

const MARK_TONE: Record<NoticeTone, string> = {
  neutral: `${MARK_BG} text-muted-foreground`,
  // «Отзыв отправлен»: зелёная галочка на своей подложке 14 % (feedback.md), не лаймом
  ok: 'bg-[hsl(var(--ok)/0.14)] text-[hsl(var(--ok))]',
  error: `${MARK_BG} text-destructive-ink`,
};

/** Значок по смыслу: все линией NOTICE_LINE (components/icons.tsx), ожидание - Spinner. */
export function NoticeGlyph({ kind }: { kind: NoticeIconKind }) {
  switch (kind) {
    case 'done':
      return <CheckIcon line={NOTICE_LINE} />;
    case 'info':
      return <InfoIcon line={NOTICE_LINE} />;
    case 'problem':
      return <WarningIcon line={NOTICE_LINE} />;
    case 'progress':
      return <Spinner />;
    case 'recovery':
      return <RecoveryIcon line={NOTICE_LINE} />;
    case 'update':
      return <UpdateIcon line={NOTICE_LINE} />;
  }
}

/** Круг знака 36 px, значок 20 px, цветом подписи: знак подсказывает, а не спорит с заголовком. */
export function NoticeMark({ tone = 'neutral', children, className }: { tone?: NoticeTone; children: React.ReactNode; className?: string }) {
  return (
    <span className={cn('flex size-9 shrink-0 items-center justify-center rounded-full [&_svg]:size-5', MARK_TONE[tone], className)} aria-hidden>
      {children}
    </span>
  );
}

/** Подложка: сплошная, радиус плитки, 14 px внутри. */
export const NoticeSurface = React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(({ className, ...props }, ref) => (
  <div ref={ref} className={cn('shade-glass shade-glass-dense relative rounded-tile', NOTICE_PAD, className)} {...props} />
));
NoticeSurface.displayName = 'NoticeSurface';

/** Серая кнопка-капсула действия. */
export function NoticeButton({ action, disabled, busy }: { action: NoticeAction; disabled?: boolean; busy?: boolean }) {
  return (
    <Button variant="secondary" className={cn(NOTICE_SECONDARY, 'shrink-0')} onClick={action.onClick} disabled={disabled}>
      {busy ? <Spinner tone="inherit" /> : action.icon}
      {action.label}
    </Button>
  );
}

export interface NoticeProps extends Omit<React.HTMLAttributes<HTMLDivElement>, 'title'> {
  /** Значок по смыслу; без него круга нет. */
  icon?: NoticeIconKind;
  tone?: NoticeTone;
  title: React.ReactNode;
  hint?: React.ReactNode;
  /** Полный текст подписи подсказкой (обрезанная ошибка ядра). */
  hintTitle?: string;
  /** Полоса под текстом, 0-100. Нет числа - нет полосы. */
  percent?: number;
  /** Действия справа в строке: NoticeButton или своя кнопка той же высоты. */
  actions?: React.ReactNode;
  onClose?: () => void;
  closeLabel?: string;
}

export const Notice = React.forwardRef<HTMLDivElement, NoticeProps>(
  ({ icon, tone = 'neutral', title, hint, hintTitle, percent, actions, onClose, closeLabel, className, ...props }, ref) => (
    <NoticeSurface ref={ref} className={cn('flex min-w-0 items-center gap-3', className)} data-shade-notice="" {...props}>
      {icon && (
        <NoticeMark tone={icon === 'problem' && tone === 'neutral' ? 'error' : tone} className="shade-notice-mark">
          <NoticeGlyph kind={icon} />
        </NoticeMark>
      )}
      <div className={cn('shade-notice-text min-w-0 flex-1', !icon && 'pl-1')}>
        <p className={NOTICE_TITLE} title={typeof title === 'string' ? title : undefined}>
          {title}
        </p>
        {hint && (
          <p className={cn('mt-0.5', NOTICE_HINT)} title={hintTitle ?? (typeof hint === 'string' ? hint : undefined)}>
            {hint}
          </p>
        )}
        {percent !== undefined && (
          // Без перехода: загрузка идёт минутами, а переход на каждое событие копит память страницы
          <div
            role="progressbar"
            aria-label={typeof title === 'string' ? title : undefined}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent}
            className="mt-2 h-1.5 overflow-hidden rounded-full bg-foreground/10"
          >
            <div className="h-full origin-left rounded-full bg-[hsl(var(--primary-edge))]" style={{ transform: `scaleX(${percent / 100})` }} />
          </div>
        )}
      </div>
      {actions && <div className="shade-notice-actions flex shrink-0 items-center gap-2">{actions}</div>}
      {onClose && <CloseButton label={closeLabel ?? ''} onClick={onClose} className="shade-notice-close static size-9 translate-y-0" />}
    </NoticeSurface>
  ),
);
Notice.displayName = 'Notice';
