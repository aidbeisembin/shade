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
import { CheckIcon, MinusIcon } from '@/shade/components/icons';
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

/** Текст справа в строке списка (размер, проценты): правый край один с кнопками и переключателями. */
export const SIDE_TEXT = 'text-sm';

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
 * Текст, который меняется на месте (описание модели, ход её загрузки): высота сразу по самому длинному
 * из возможных, поэтому карточки и строки не прыгают (владелец 28.12.2026). Остальные варианты лежат
 * под видимым невидимыми и скрыты от диктора.
 */
export function StableText({ value, variants, strong }: { value: string; variants: readonly string[]; strong?: boolean }) {
  return (
    <span className="grid">
      {[...new Set(variants)].filter((v) => v !== value).map((v) => (
        <span key={v} aria-hidden className="invisible col-start-1 row-start-1 text-pretty">
          {typo(v)}
        </span>
      ))}
      <span aria-live="polite" className={cn('col-start-1 row-start-1 text-pretty', strong && 'text-foreground')}>
        {typo(value)}
      </span>
    </span>
  );
}

/** Круглая подложка значка: у выбранного лаймовая. */
function IconPlate({ checked, small, children }: { checked: boolean; small?: boolean; children: ReactNode }) {
  return (
    <span
      aria-hidden
      className={cn(
        'grid shrink-0 place-items-center rounded-full transition-colors',
        small ? 'size-10' : 'size-11',
        checked ? 'bg-primary text-primary-foreground' : 'bg-foreground/[0.06] text-muted-foreground',
      )}
    >
      {children}
    </span>
  );
}

/**
 * Строка списка выбора: кружок (или значок, `icon`: тогда выбранная обведена, как карточка), название, метка, описание; справа одно действие (`side`), стоит
 * рядом с пунктом, а не внутри role="radio" (вложенное управление). Выключенная остаётся видна
 * с причиной в описании.
 */
export function ChoiceRow({
  checked,
  disabled,
  onSelect,
  icon,
  title,
  badge,
  about,
  status,
  facts,
  side,
}: {
  checked: boolean;
  disabled?: boolean;
  onSelect: () => void;
  /** Значок вместо кружка выбора. */
  icon?: ReactNode;
  title: string;
  badge?: string;
  about?: ReactNode;
  /** Строка состояния под описанием: ход загрузки, ошибка с «Повторить». */
  status?: ReactNode;
  /** Наглядное справа перед действием (шкалы модели); в узком окне прячется, то же сказано описанием. */
  facts?: ReactNode;
  side?: ReactNode;
}) {
  const id = useId();
  return (
    <div
      className={cn(
        'flex min-h-16 items-center gap-3 rounded-nested px-3 py-2.5 transition-colors',
        icon && 'border-2',
        icon && checked ? 'shade-chip-on' : 'border-transparent has-[[role=radio]:hover:not([aria-disabled])]:bg-muted',
      )}
      data-choice-row
    >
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
          'flex min-w-0 flex-1 gap-3 rounded-lg text-left outline-none focus-visible:ring-2 focus-visible:ring-ring',
          !checked && !disabled && 'cursor-pointer',
          disabled && 'cursor-default',
          icon ? 'items-center' : 'items-start',
        )}
      >
        {icon ? <IconPlate checked={checked} small>{icon}</IconPlate> : <span
          aria-hidden
          className={cn('shade-radio mt-0.5 grid size-5 shrink-0 place-items-center rounded-full border-2', checked && 'shade-radio-on', disabled && 'shade-radio-off')}
        >
          {checked && <span className="size-2.5 rounded-full bg-[hsl(var(--primary-edge))]" />}
        </span>}
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span id={`${id}-title`} className="text-[15px] font-medium leading-5">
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
      {facts && <div className="hidden shrink-0 lg:block">{facts}</div>}
      {/* Со шкалами место под действие есть всегда: столбцы шкал в списке стоят ровно */}
      {(side || facts) && <div className={cn('flex shrink-0 items-center', facts && 'lg:min-w-[108px] lg:justify-end')}>{side}</div>}
    </div>
  );
}

/**
 * Карточка выбора: знак, название, метка, описание, внизу наглядное (`facts`) и одно действие (`side`).
 * `points`: плюсы и минусы, по строке на каждый; `by`: чья модель, приглушённо рядом с названием.
 * Для двух-трёх главных вариантов рядом; остальные строками (ChoiceRow). Низ одной высоты с действием и
 * без него, описание через StableText: карточка не меняет высоту ни в одном состоянии. Нажимается вся карточка,
 * действие стоит поверх и не вложено в role="radio".
 */
export function ChoiceCard({
  checked,
  onSelect,
  icon,
  title,
  by,
  badge,
  about,
  points,
  facts,
  side,
}: {
  checked: boolean;
  onSelect: () => void;
  icon: ReactNode;
  title: string;
  by?: string;
  badge?: string;
  about?: ReactNode;
  points?: readonly { good: boolean; /** «Плюс» или «Минус» для диктора. */ mark: string; text: string }[];
  facts?: ReactNode;
  side?: ReactNode;
}) {
  const id = useId();
  return (
    <div
      className={cn(
        'relative flex min-w-0 flex-col rounded-tile border-2 p-4 transition-colors has-[[role=radio]:focus-visible]:ring-2 has-[[role=radio]:focus-visible]:ring-ring',
        checked ? 'shade-chip-on' : 'border-transparent bg-muted',
        !checked && 'has-[[role=radio]:hover]:bg-input',
      )}
      data-choice-card
    >
      <div
        role="radio"
        aria-checked={checked}
        aria-labelledby={`${id}-title`}
        aria-describedby={[about && `${id}-about`, points && `${id}-points`].filter(Boolean).join(' ') || undefined}
        tabIndex={0}
        onClick={() => !checked && onSelect()}
        onKeyDown={(e) => {
          if ((e.key === ' ' || e.key === 'Enter') && !checked) {
            e.preventDefault();
            onSelect();
          }
        }}
        className={cn('absolute inset-0 rounded-[inherit] outline-none', !checked && 'cursor-pointer')}
      />
      <div className="pointer-events-none flex items-start justify-between gap-3">
        <IconPlate checked={checked}>{icon}</IconPlate>
        {badge && <Badge>{badge}</Badge>}
      </div>
      <p id={`${id}-title`} className="pointer-events-none mt-3 text-[17px] font-semibold leading-6">
        {title}
        {by && <span className="ml-1.5 text-sm font-normal text-muted-foreground">{by}</span>}
      </p>
      {about && (
        <p id={`${id}-about`} className="pointer-events-none mt-0.5 text-pretty text-sm leading-5 text-muted-foreground">
          {text(about)}
        </p>
      )}
      {points && (
        <ul id={`${id}-points`} className="pointer-events-none mt-3 flex flex-col gap-1.5 text-sm leading-5">
          {points.map((p) => {
            const Mark = p.good ? CheckIcon : MinusIcon;
            return (
              <li key={p.text} className={cn('flex gap-2', !p.good && 'text-muted-foreground')}>
                <Mark className={cn('mt-[3px] size-3.5 shrink-0', p.good && 'text-[hsl(var(--primary-ink))]')} aria-hidden />
                <span className="sr-only">{p.mark}</span>
                <span className="min-w-0 text-pretty">{typo(p.text)}</span>
              </li>
            );
          })}
        </ul>
      )}
      <div className="pointer-events-none mt-auto flex h-[52px] items-end justify-between gap-4 pt-4">
        {facts}
        {side && <div className="pointer-events-auto relative ml-auto flex items-center">{side}</div>}
      </div>
    </div>
  );
}

/** Шкала из трёх делений с подписью: «Точность», «Скорость». Диктору читается «Точность: 2 из 3». */
export function Scale({ label, value, spoken }: { label: string; value: 1 | 2 | 3; spoken: string }) {
  return (
    <span className="flex flex-col gap-1.5">
      <span className="text-xs leading-4 text-muted-foreground" aria-hidden>
        {label}
      </span>
      <span className="flex gap-1" aria-hidden>
        {[1, 2, 3].map((n) => (
          <span key={n} className={cn('h-1.5 w-5 rounded-full', n > value ? 'bg-foreground/[0.12]' : 'bg-[hsl(var(--primary-edge))]')} />
        ))}
      </span>
      <span className="sr-only">{spoken}</span>
    </span>
  );
}
