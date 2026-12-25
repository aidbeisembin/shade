// Стопка уведомлений над записью: всё, что не про текущую запись (docs/ui/notifications.md).
// Карточки из хранилища lib/corner.ts, рисует одно устройство Notice (ui/notice.tsx) или своя
// разметка (отзыв, обновление, загрузка моделей оригинала).
//  - По центру колонки, одной ширины с карточками дока и капсулой записи (lib/notice-stack.ts).
//  - Видна одна карточка, последняя; остальные за кнопкой «Ещё N» над ней. У записи своя карточка
//    (corner.cover, ставит RecordDock) - из стопки видна только кнопка. Нажатие раскрывает столбик
//    вверх, «Свернуть», Esc или нажатие мимо сворачивают.
//  - Под указателем, в фокусе, в раскрытой стопке и в свёрнутом окне время стоит.
//  - Появление: проявляется и поднимается снизу, прежняя уезжает под неё и гаснет; уход на месте.
//    Высота через grid-template-rows, без размытия и без обрезки: тень живёт вместе с карточкой
//    (globals.css); prefers-reduced-motion: только прозрачность.
//  - Фокус не перехватывается: карточка появляется, но фокус остаётся, где был.
'use client';

import * as React from 'react';
import { useSyncExternalStore } from 'react';
import { corner, stackView, type CornerEntry } from '@/shade/lib/corner';
import { previewCorner } from '@/shade/lib/corner-preview';
import { Notice, NoticeButton } from '@/shade/components/ui/notice';
import { cn } from '@/shade/lib/utils';
import { placeLeaving, type Presence } from '@/shade/lib/corner-presence';
import { useLang } from '@/shade/lib/lang';
import { t, tf, tp } from '@/shade/strings';

/**
 * Сколько держится уходящая карточка (.shade-corner-item[data-leaving] в globals.css): гаснет
 * 160 мс, место закрывается за 280 мс.
 */
export const CORNER_LEAVE_MS = 300;

const EMPTY: CornerEntry[] = [];

/** Карточка стопки: Notice по виду записи или своя разметка. */
export function CornerCard({ entry, onDismiss }: { entry: CornerEntry; onDismiss: () => void }) {
  useLang();
  const v = entry.view;
  if (v.render) return <>{v.render({ dismiss: onDismiss })}</>;
  const error = v.role === 'alert' || v.tone === 'error';
  return (
    <Notice
      role={error ? 'alert' : 'status'}
      className="w-full"
      icon={v.icon}
      tone={v.tone ?? (error ? 'error' : 'neutral')}
      title={v.title}
      hint={v.hint}
      hintTitle={v.hintTitle}
      percent={v.percent}
      data-corner-id={entry.id}
      actions={
        v.action && (
          <NoticeButton
            action={{
              ...v.action,
              onClick: () => {
                v.action?.onClick();
                onDismiss();
              },
            }}
          />
        )
      }
      onClose={v.closable === false ? undefined : onDismiss}
      closeLabel={t('toasterClose')}
    />
  );
}

/**
 * Уходящие карточки держатся ещё CORNER_LEAVE_MS с последним видом и на своём месте
 * (placeLeaving). Уходящие считаются прямо в рендере по прошлой отрисовке: если узнавать их
 * в эффекте, на один рендер карточка пропадает, React собирает узел заново и анимация
 * появления запускается снова (закрытая карточка «мигала», до 22.11.2026).
 */
function usePresence(entries: CornerEntry[]): Array<Presence<CornerEntry>> {
  const last = React.useRef<Array<Presence<CornerEntry>>>(entries.map((entry) => ({ entry, leaving: false })));
  // Ушли до конца (свой объект записи: тот же id может прийти снова новой карточкой)
  const expired = React.useRef(new Set<CornerEntry>());
  const timers = React.useRef(new Map<CornerEntry, number>());
  const [, bump] = React.useReducer((n: number) => n + 1, 0);

  const liveIds = new Set(entries.map((e) => e.id));
  const gone = last.current.filter((p) => !liveIds.has(p.entry.id) && !expired.current.has(p.entry)).map((p) => p.entry);
  const items = placeLeaving(
    last.current.map((p) => p.entry.id),
    entries,
    gone,
  );

  React.useLayoutEffect(() => {
    last.current = items;
    expired.current.clear();
    const leaving = new Set(items.filter((p) => p.leaving).map((p) => p.entry));
    for (const entry of leaving) {
      if (timers.current.has(entry)) continue;
      const id = window.setTimeout(() => {
        timers.current.delete(entry);
        expired.current.add(entry);
        bump();
      }, CORNER_LEAVE_MS);
      timers.current.set(entry, id);
    }
  });

  React.useEffect(() => {
    const all = timers.current;
    return () => all.forEach((id) => window.clearTimeout(id));
  }, []);

  return items;
}

export function CornerStack() {
  useLang();
  const entries = useSyncExternalStore(corner.subscribe, corner.getSnapshot, () => EMPTY);
  const covered = useSyncExternalStore(corner.subscribe, () => corner.covered, () => false);
  const expanded = useSyncExternalStore(corner.subscribe, () => corner.expanded, () => false);
  const [hovered, setHovered] = React.useState(false);
  const [focused, setFocused] = React.useState(false);
  const root = React.useRef<HTMLElement>(null);

  // Разработка: ?corner=three|four|trash2 (corner-preview.ts)
  React.useEffect(() => previewCorner(new URLSearchParams(window.location.search)), []);
  React.useEffect(() => corner.hold('hover', hovered), [hovered]);
  React.useEffect(() => corner.hold('focus', focused), [focused]);
  // Свёрнутое окно: время стоит (человек не видит карточку)
  React.useEffect(() => {
    const sync = () => corner.hold('hidden', document.visibilityState === 'hidden');
    sync();
    document.addEventListener('visibilitychange', sync);
    return () => document.removeEventListener('visibilitychange', sync);
  }, []);
  // Прятать больше нечего: стопка сворачивается сама; опустела - и пауза снимается, даже если
  // указатель ушёл вместе с карточкой
  const { hidden: rest } = stackView(entries.length, { covered });
  React.useEffect(() => {
    if (rest === 0) corner.expand(false);
    if (entries.length > 0) return;
    setHovered(false);
    setFocused(false);
  }, [rest, entries.length]);
  React.useEffect(() => {
    if (!expanded) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && corner.expand(false);
    const onDown = (e: PointerEvent) => !root.current?.contains(e.target as Node) && corner.expand(false);
    window.addEventListener('keydown', onKey);
    window.addEventListener('pointerdown', onDown);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pointerdown', onDown);
    };
  }, [expanded]);

  const items = usePresence(entries);
  const { shown } = stackView(entries.length, { expanded, covered });
  const visible = new Set((shown > 0 ? entries.slice(-shown) : []).map((e) => e.id));

  return (
    <section
      ref={root}
      aria-label={t('toasterRegion')}
      className="shade-corner pointer-events-none fixed z-50"
      data-expanded={expanded || undefined}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setFocused(false)}
    >
      <div className="shade-corner-list">
        <div className="shade-corner-item shade-corner-more" data-folded={rest === 0 || undefined} data-alone={shown === 0 || undefined} aria-hidden={rest === 0 || undefined}>
          <div>
            <button
              type="button"
              className="shade-glass shade-glass-dense pointer-events-auto relative flex h-8 items-center rounded-full px-3.5 text-[13px] font-medium tabular-nums text-muted-foreground hover:text-foreground transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              aria-label={expanded ? t('collapse') : tp('cornerMore', rest)}
              aria-expanded={expanded}
              disabled={rest === 0}
              onClick={() => corner.expand(!expanded)}
            >
              {expanded ? t('collapse') : tf('cornerMoreShort', { n: Math.max(1, rest) })}
            </button>
          </div>
        </div>
        {items.map(({ entry, leaving }) => {
          const folded = !leaving && !visible.has(entry.id);
          return (
            <div
              key={entry.id}
              className={cn('shade-corner-item', !folded && !leaving && 'pointer-events-auto')}
              data-leaving={leaving || undefined}
              data-folded={folded || undefined}
              data-corner-custom={entry.view.render ? '' : undefined}
              aria-hidden={leaving || folded || undefined}
              // Спрятанные кнопки не ловят фокус. React 18 не знает inert: атрибут ставится сам
              ref={(el) => void el?.toggleAttribute('inert', leaving || folded)}
            >
              <div>
                <CornerCard entry={entry} onDismiss={() => corner.dismiss(entry.id)} />
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
