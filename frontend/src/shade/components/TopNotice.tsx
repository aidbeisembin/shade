// Место сверху по центру окна: только карточка обновления («Доступна версия», «Обновляю…»,
// «Не получилось обновить»). Решение владельца 10.12.2026 отменяет для неё правило «всё в правом
// нижнем углу» (docs/ui/notifications.md): обновление касается всего приложения, а не одной
// встречи, и сверху его видно, не задевая угол с карточками про встречи.
//  - Ширина и отступы: lib/notice-stack.ts (topNoticeLayout): по центру окна, по бокам не ближе
//    88 px к краю (колонка 72 px со светофором слева), не шире 620 px (TOP_WIDTH); низ дока с кнопкой записи
//    далеко внизу, даже в окне 640 × 520.
//  - Выезжает сверху вниз 220 мс и уходит так же вверх 200 мс (globals.css, .shade-top-item);
//    prefers-reduced-motion: только прозрачность, без движения.
//  - Уходящая держит последний вид TOP_LEAVE_MS, узел тот же (переход, а не новая анимация).
//  - Своя высота в --shade-top-reserve: угол (CornerStack) не поднимается выше неё, обе видны.
//  - Портал в body: родитель дока с transform не сдвигает fixed.
'use client';

import * as React from 'react';
import { createPortal } from 'react-dom';
import { topReserve } from '@/shade/lib/notice-stack';
import { useLang } from '@/shade/lib/lang';
import { t } from '@/shade/strings';

/** Сколько держится уходящая карточка (.shade-top-item[data-leaving] в globals.css). */
export const TOP_LEAVE_MS = 200;

const RESERVE_VAR = '--shade-top-reserve';

export function TopNotice({ children }: { children: React.ReactNode | null }) {
  const [mounted, setMounted] = React.useState(false);
  React.useEffect(() => setMounted(true), []);
  return mounted ? createPortal(<TopNoticeBody>{children}</TopNoticeBody>, document.body) : null;
}

/** Само место без портала (тест top-notice.test.tsx рисует его напрямую). */
export function TopNoticeBody({ children }: { children: React.ReactNode | null }) {
  useLang();

  // Уходящая считается прямо в рендере: если узнавать её в эффекте, на один рендер узел пропадёт
  // и вернётся новым (тот же урок, что у угла, CornerStack.usePresence)
  const last = React.useRef<React.ReactNode>(null);
  const [, bump] = React.useReducer((n: number) => n + 1, 0);
  let content = children;
  let leaving = false;
  if (children) last.current = children;
  else if (last.current) {
    content = last.current;
    leaving = true;
  }
  React.useEffect(() => {
    if (!leaving) return;
    const timer = window.setTimeout(() => {
      last.current = null;
      bump();
    }, TOP_LEAVE_MS);
    return () => window.clearTimeout(timer);
  }, [leaving]);

  const ref = React.useRef<HTMLDivElement>(null);
  const present = content !== null && content !== undefined && content !== false;
  React.useEffect(() => {
    const root = document.documentElement.style;
    const el = ref.current;
    if (!present || !el) {
      root.removeProperty(RESERVE_VAR);
      return;
    }
    const write = () => root.setProperty(RESERVE_VAR, `${topReserve(el.offsetHeight)}px`);
    write();
    const ro = new ResizeObserver(write);
    ro.observe(el);
    return () => {
      ro.disconnect();
      root.removeProperty(RESERVE_VAR);
    };
  }, [present]);

  if (!present) return null;
  return (
    <section aria-label={t('toasterRegion')} className="shade-top pointer-events-none fixed z-50">
      <div ref={ref} className={leaving ? 'shade-top-item' : 'shade-top-item pointer-events-auto'} data-leaving={leaving || undefined} aria-hidden={leaving || undefined}>
        {content}
      </div>
    </section>
  );
}
