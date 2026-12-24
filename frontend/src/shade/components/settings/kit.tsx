'use client';

// Каркас Настроек, один на все вкладки (решение владельца 04.12.2026, docs/ui/settings.md):
//  - Section: заголовок раздела 22/28 700, разделы через 32 px;
//  - Row: название слева (15 px 500), под ним подпись не длиннее двух строк (14 px, muted),
//    высота от 72 px (поле 48 + отступы), чтобы строки с полем и с подписью были одной высоты;
//    управление справа в колонке CONTROL_W, отступы одни;
//  - Segmented: выбор из нескольких коротких пунктов таблетками, как вкладки и фильтры главной;
//  - ChoiceRow: строка списка (модели): кружок, название, метка, описание, справа одно действие.
// Тексты проходят через typo(): неразрывные пробелы после предлогов и коротких слов.

import { useId, type ReactNode, type SelectHTMLAttributes } from 'react';
import { CaretDown } from '@phosphor-icons/react';
import { typo } from '@/shade/lib/typograph';
import { cn } from '@/shade/lib/utils';

/** Ширина колонки управления: выбор из списка, кнопка, поле. Переключатель встаёт у её правого края. */
export const CONTROL_W = 'w-[240px]';

/** Поле выбора и ввода в колонке управления: таблетка 48 px. */
export const FIELD =
  'h-12 w-full appearance-none rounded-full bg-muted px-5 text-[15px] text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:opacity-60';

/** Выбор из списка в колонке управления: таблетка со стрелкой справа (без неё поле читается как кнопка). */
export function SelectField({ className, children, ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <span className="relative block w-full">
      <select {...props} className={cn(FIELD, 'pr-11', className)}>
        {children}
      </select>
      <CaretDown aria-hidden weight="bold" className="pointer-events-none absolute right-5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
    </span>
  );
}

/** Текст справа в строке списка (размер, проценты) с тем же отступом, что у текста кнопки: правый край один. */
export const SIDE_TEXT = 'px-4 text-sm';

const text = (v: ReactNode) => (typeof v === 'string' ? typo(v) : v);

/** Раздел: заголовок и строки под ним. */
export function Section({ title, children, className }: { title?: string; children: ReactNode; className?: string }) {
  return (
    <section className={className} aria-label={title}>
      {title && <h2 className="text-[22px] font-bold leading-7 tracking-tight">{typo(title)}</h2>}
      <div className={cn('flex flex-col', title && 'mt-2')}>{children}</div>
    </section>
  );
}

/**
 * Строка: название и подпись слева, управление справа. `wide`: управление по своей ширине
 * (таблетки языка), а не в колонке. `id`: якорь строки (переход «изменить язык»).
 */
export function Row({
  title,
  hint,
  children,
  wide,
  id,
  hintLive,
}: {
  title: ReactNode;
  hint?: ReactNode;
  children?: ReactNode;
  wide?: boolean;
  id?: string;
  /** Подпись меняется от выбора в строке: читалка экрана её озвучит. */
  hintLive?: boolean;
}) {
  const hintId = useId();
  return (
    <div id={id} className="flex min-h-[72px] flex-wrap items-center gap-x-6 gap-y-3 py-3" data-settings-row>
      <div className="min-w-0 flex-1 basis-64">
        <p className="text-[15px] font-medium leading-5">{text(title)}</p>
        {hint && (
          <div id={hintId} aria-live={hintLive ? 'polite' : undefined} className="shade-hint mt-1 text-sm leading-5 text-muted-foreground" data-settings-hint>
            {typeof hint === 'string' ? <p>{typo(hint)}</p> : hint}
          </div>
        )}
      </div>
      {children !== undefined && children !== null && (
        // Переключатель по своей ширине: в колонке 240 px он не помещался рядом с подписью в узком
        // окне, уходил под неё и повисал посреди строки
        <div className={cn('flex shrink-0 items-center justify-end has-[>[role=switch]]:w-auto has-[>[data-switch-slot]]:w-auto', wide ? 'max-w-full' : CONTROL_W, '[&>button:not([role=switch])]:w-full')}>{children}</div>
      )}
    </div>
  );
}

/** Таблетки выбора: как вкладки Настроек (рамка 2 px акцентом у выбранной, .shade-chip-on). */
export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
  disabled,
  id,
}: {
  /** null: ни один пункт не выбран, с клавиатуры доступен первый. */
  value: T | null;
  options: readonly { value: T; label: string }[];
  onChange: (next: T) => void;
  label: string;
  disabled?: boolean;
  id?: string;
}) {
  const move = (from: number, step: number) => {
    const next = options[(from + step + options.length) % options.length];
    onChange(next.value);
    // Фокус за выбором: стрелки как у системной группы переключателей
    requestAnimationFrame(() => (document.querySelector(`[data-seg="${id ?? label}"][data-value="${next.value}"]`) as HTMLElement | null)?.focus());
  };
  return (
    <div id={id} role="radiogroup" aria-label={label} className="flex flex-wrap gap-2">
      {options.map((o, i) => {
        const on = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={on}
            tabIndex={on || (value === null && i === 0) ? 0 : -1}
            disabled={disabled}
            data-seg={id ?? label}
            data-value={o.value}
            onClick={() => !on && onChange(o.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
                e.preventDefault();
                move(i, 1);
              } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
                e.preventDefault();
                move(i, -1);
              }
            }}
            className={cn(
              'inline-flex h-10 items-center whitespace-nowrap rounded-full border-2 px-4 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:opacity-60',
              on
                ? 'shade-chip-on font-medium text-foreground'
                : // На стекле диалога в тёмной теме bg-muted сливается с подложкой: там тон текста
                  'border-transparent bg-muted text-muted-foreground hover:bg-input hover:text-foreground [.shade-glass-pop_&]:bg-foreground/[0.08] [.shade-glass-pop_&]:hover:bg-foreground/[0.14]',
            )}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

/** Метка у строки: одно слово («Рекомендуем»). */
export function Badge({ children }: { children: string }) {
  return <span className="shade-badge rounded-full px-2 py-0.5 text-[12px] font-medium leading-4">{children}</span>;
}

/**
 * Строка списка выбора: кружок, название, метка, описание; справа одно действие (`side`), стоит
 * рядом с пунктом, а не внутри role="radio" (вложенное управление). Выключенная остаётся видна
 * с причиной в описании.
 */
export function ChoiceRow({
  checked,
  disabled,
  onSelect,
  title,
  badge,
  about,
  status,
  side,
}: {
  checked: boolean;
  disabled?: boolean;
  onSelect: () => void;
  title: string;
  badge?: string;
  about?: ReactNode;
  /** Строка состояния под описанием: ход загрузки, ошибка с «Повторить». */
  status?: ReactNode;
  side?: ReactNode;
}) {
  const id = useId();
  return (
    <div className="flex min-h-16 items-center gap-3 rounded-nested px-3 py-2.5 transition-colors has-[[role=radio]:hover:not([aria-disabled])]:bg-muted" data-choice-row>
      <div
        role="radio"
        aria-checked={checked}
        aria-labelledby={`${id}-title`}
        aria-describedby={about ? `${id}-about` : undefined}
        aria-disabled={disabled || undefined}
        tabIndex={disabled ? -1 : 0}
        onClick={() => !disabled && !checked && onSelect()}
        onKeyDown={(e) => {
          if ((e.key === ' ' || e.key === 'Enter') && !disabled && !checked) {
            e.preventDefault();
            onSelect();
          }
        }}
        className={cn(
          'flex min-w-0 flex-1 items-start gap-3 rounded-lg text-left outline-none focus-visible:ring-2 focus-visible:ring-ring',
          !checked && !disabled && 'cursor-pointer',
          disabled && 'cursor-default',
        )}
      >
        <span
          aria-hidden
          className={cn('shade-radio mt-0.5 grid size-5 shrink-0 place-items-center rounded-full border-2', checked && 'shade-radio-on', disabled && 'shade-radio-off')}
        >
          {checked && <span className="size-2.5 rounded-full bg-[hsl(var(--primary-edge))]" />}
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span id={`${id}-title`} className={cn('text-[15px] font-medium leading-5', disabled && 'shade-text-off')}>
              {title}
            </span>
            {badge && <Badge>{badge}</Badge>}
          </span>
          {about && (
            <span id={`${id}-about`} className="mt-0.5 block text-sm leading-5 text-muted-foreground">
              {text(about)}
            </span>
          )}
          {status}
        </span>
      </div>
      {side && <div className="flex shrink-0 items-center">{side}</div>}
    </div>
  );
}
