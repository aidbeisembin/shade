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

/** Текст справа в строке списка (размер, проценты): правый край один с кнопками и переключателями. */
export const SIDE_TEXT = 'text-sm';

const text = (v: ReactNode) => (typeof v === 'string' ? typo(v) : v);

/** Раздел: заголовок и строки под ним. */
export function Section({ title, aside, children, className }: { title?: string; /** Справа в строке заголовка: своя строка не занимает высоту окна. */ aside?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={className} aria-label={title}>
      {title && (
        <div className="flex flex-wrap items-baseline justify-between gap-x-4">
          <h2 className="text-[22px] font-bold leading-7 tracking-tight">{typo(title)}</h2>
          {aside}
        </div>
      )}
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

/** Число на карточке: доля крупной плиткой со шкалой от 0 до 100 % или минуты строкой с циферблатом. */
// `best`: лучшее среди соседних карточек, только оно лаймовое
export type CardFigure =
  /** `share: null`: доли нет, вместо числа слова («не понимает»), шкала пустая. */
  | { kind: 'share'; label: string; value: string; share: number | null; best?: boolean }
  | { kind: 'minutes'; label: string; value: string; minutes: number; best?: boolean };

/** Плитка факта внутри карточки или окна: число крупно, подпись в два-три слова. */
export const FACT_TILE = 'rounded-xl bg-foreground/[0.05] p-3';

/** Минуты на циферблате часа: сектор от двенадцати, целый круг - час. */
function HourDial({ minutes }: { minutes: number }) {
  const angle = (Math.min(minutes, 59) / 60) * 2 * Math.PI;
  const x = 10 + 8 * Math.sin(angle);
  const y = 10 - 8 * Math.cos(angle);
  return (
    <svg viewBox="0 0 20 20" className="size-5 shrink-0" aria-hidden>
      <circle cx="10" cy="10" r="9" className="fill-foreground/[0.06] stroke-foreground/25" strokeWidth="1.5" />
      <path d={`M10 10V2A8 8 0 ${minutes > 30 ? 1 : 0} 1 ${x.toFixed(2)} ${y.toFixed(2)}Z`} className="fill-foreground" />
    </svg>
  );
}

function FigureTile({ label, value, share, best }: { label: string; value: string; share: number | null; best?: boolean }) {
  return (
    <div className={cn(FACT_TILE, 'flex min-w-0 flex-col', best && 'shade-best')}>
      <dt className="text-pretty text-[13px] leading-[18px] text-muted-foreground">{text(label)}</dt>
      {/* Число выше подписи на экране, а для диктора после неё */}
      <dd className={cn('order-first flex h-8 items-center whitespace-nowrap font-semibold tabular-nums', share === null ? 'text-[15px]' : 'text-[28px] tracking-[-0.02em]')}>{value}</dd>
      {/* Шкала одна у всех карточек, от 0 до 100 %: длину сравнивают и внутри карточки, и между ними */}
      <dd aria-hidden className="mt-auto pt-2">
        <span className="block h-1.5 overflow-hidden rounded-full bg-foreground/[0.12]">
          <span className={cn('block h-full rounded-full', best ? 'bg-[hsl(var(--primary-edge))]' : 'bg-foreground/40')} style={{ width: `${share ?? 0}%` }} />
        </span>
      </dd>
    </div>
  );
}

/**
 * Карточка выбора: сверху знак и метка совета в правом углу, под ними название и чья модель, одна
 * строка «для чего», ниже числа (`figures`), одинаковые у соседних карточек: их сравнивают взглядом
 * поперёк. Последняя строка (`foot`) под чертой держит действие; пока модель качается, черта
 * заполняется (`progress`). Описание через StableText, низ одной высоты: карточка не меняет высоту ни
 * в одном состоянии. Нажимается вся карточка, действие стоит поверх и не вложено в role="radio".
 */
export function ChoiceCard({
  checked,
  onSelect,
  icon,
  title,
  by,
  badge,
  about,
  figures = [],
  sharesTitle,
  foot,
}: {
  checked: boolean;
  onSelect: () => void;
  icon: ReactNode;
  title: string;
  by?: string;
  badge?: string;
  about?: ReactNode;
  figures?: readonly CardFigure[];
  /** Чего доли: одно слово над плитками, чтобы не повторять его в каждой подписи. */
  sharesTitle?: string;
  foot: { label: string; value: ReactNode; /** Сколько скачано, 0-100. */ progress?: number };
}) {
  const id = useId();
  const shares = figures.filter((f) => f.kind === 'share');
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
        aria-describedby={[about && `${id}-about`, figures.length > 0 && `${id}-figures`].filter(Boolean).join(' ') || undefined}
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
      {/* Метка в углу карточки, название под знаком: рядом с длинным названием метке тесно (владелец 31.12.2026) */}
      <div id={`${id}-title`} className="pointer-events-none">
        <span className="flex items-start justify-between gap-2">
          <IconPlate checked={checked}>{icon}</IconPlate>
          {badge && <Badge>{badge}</Badge>}
        </span>
        {/* Чья модель в одной строке с названием: три карточки целиком входят в окно по высоте */}
        <span className="mt-2 flex min-w-0 items-baseline gap-2 leading-6">
          <span className="truncate text-[17px] font-semibold">{title}</span>
          {by && <span className="shrink-0 text-[13px] text-muted-foreground">{by}</span>}
        </span>
      </div>
      {about && (
        <p id={`${id}-about`} className="pointer-events-none mt-2 text-pretty text-[15px] leading-5">
          {text(about)}
        </p>
      )}
      <div className="pointer-events-none mt-auto pt-3 text-sm leading-5">
        {figures.length > 0 && (
          <div id={`${id}-figures`} className="mb-2.5">
            {shares.length > 0 && sharesTitle && <p className="mb-1.5 text-muted-foreground">{sharesTitle}</p>}
            <dl>
            <div className={cn('grid gap-2', shares.length > 1 && 'grid-cols-2')}>
              {shares.map((f) => (
                <FigureTile key={f.label} {...f} />
              ))}
            </div>
            {figures.map(
              (f) =>
                f.kind === 'minutes' && (
                  <div key={f.label} className="mt-2.5 flex items-center justify-between gap-3">
                    <dt className="flex min-w-0 items-center gap-2 text-muted-foreground">
                      <HourDial minutes={f.minutes} />
                      {f.label}
                    </dt>
                    <dd className={cn('shrink-0 whitespace-nowrap font-semibold tabular-nums', f.best && 'shade-badge -mr-2 rounded-full px-2')}>{f.value}</dd>
                  </div>
                ),
            )}
            </dl>
          </div>
        )}
        <span aria-hidden className="block h-0.5 overflow-hidden rounded-full bg-foreground/[0.08]">
          {foot.progress !== undefined && <span className="block h-full rounded-full bg-[hsl(var(--primary-edge))]" style={{ width: `${foot.progress}%` }} />}
        </span>
        <div className="mt-2.5 flex h-5 items-center justify-between gap-3">
          <span className="text-muted-foreground">{foot.label}</span>
          <span className="pointer-events-auto relative flex shrink-0 items-center font-medium tabular-nums">{foot.value}</span>
        </div>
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
