// Все уведомления на одной оси: внизу по центру колонки страницы, одной ширины с капсулой записи
// (решение владельца 25.12.2026, docs/ui/notifications.md). Стопка (CornerStack) стоит над тем, что
// сейчас в доке записи (RecordDock): кнопка, капсула, карточка итога или вопрос.
//
// RecordDock меряет себя и пишет в :root переменные, стиль стопки в globals.css (.shade-corner) их читает:
//   --shade-stack-right   от правого края окна до правого края колонки дока;
//   --shade-stack-w       ширина колонки дока;
//   --shade-stack-bottom  от низа окна до низа дока;
//   --shade-toast-w       ширина карточек;
//   --shade-stack-lift    высота содержимого дока плюс зазор; в доке пусто - 0.
// Подъём идёт через transform с плавным переходом. Уходящие карточки дока (aria-hidden) в высоту не
// входят: стопка едет на новое место одновременно с их уходом, а не после него.
'use client';

import { useEffect, useLayoutEffect, type RefObject } from 'react';

/** Зазор между карточками и до содержимого дока, как между плитками (--tile-gap). */
export const STACK_GAP = 8;

/** Ширина уведомлений и капсулы записи, px. Класс NOTICE_W ниже повторяет это число для Tailwind. */
export const NOTICE_WIDTH = 520;
export const NOTICE_W = 'w-[520px] max-w-full';

/** Поле от края колонки, как поле дока (px-4). */
export const NOTICE_EDGE = 16;

/** Ширина карточки в колонке: 520 px, а в узком окне вся колонка без полей. */
export function noticeWidth(columnWidth: number): number {
  return Math.max(0, Math.min(NOTICE_WIDTH, columnWidth - 2 * NOTICE_EDGE));
}

/** На сколько стопка стоит выше низа дока. */
export function stackLift(contentHeight: number): number {
  return contentHeight > 0 ? Math.round(contentHeight) + STACK_GAP : 0;
}

const useIsoLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

const VARS = ['--shade-stack-right', '--shade-stack-w', '--shade-stack-bottom', '--shade-toast-w', '--shade-stack-lift'] as const;

let last = '';

function write(section: HTMLElement) {
  const rect = section.getBoundingClientRect();
  // Верх содержимого по раскладке (offsetTop), а не по getBoundingClientRect: у появляющихся
  // элементов идёт transform, он не должен сдвигать стопку
  let top = section.offsetHeight;
  for (const child of Array.from(section.children) as HTMLElement[]) {
    if (child.offsetHeight > 0 && child.getAttribute('aria-hidden') !== 'true') top = Math.min(top, child.offsetTop);
  }
  const values = [
    `${Math.max(0, Math.round(window.innerWidth - rect.right))}px`,
    `${Math.round(rect.width)}px`,
    `${Math.max(0, Math.round(window.innerHeight - rect.bottom))}px`,
    `${noticeWidth(rect.width)}px`,
    `${stackLift(section.offsetHeight - top)}px`,
  ];
  const key = values.join(' ');
  if (key === last) return;
  last = key;
  const root = document.documentElement.style;
  VARS.forEach((name, i) => root.setProperty(name, values[i]));
}

/**
 * Меряет док и держит переменные стопки в актуальном виде: после каждой отрисовки дока
 * (появилась или ушла карточка), при изменении его размера и окна.
 */
export function useNoticeStackAnchor(ref: RefObject<HTMLElement>) {
  useIsoLayoutEffect(() => {
    if (ref.current) write(ref.current);
  });

  useEffect(() => {
    const section = ref.current;
    if (!section) return;
    const update = () => write(section);
    // Запись в следующем кадре: ширина, поставленная прямо в ответе наблюдателя, меняет карточки,
    // за которыми следят другие наблюдатели, и WebKit писал в журнал «ResizeObserver loop completed
    // with undelivered notifications» при каждом изменении окна
    let raf = 0;
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(update);
    });
    ro.observe(section);
    window.addEventListener('resize', update);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      window.removeEventListener('resize', update);
      last = '';
      VARS.forEach((name) => document.documentElement.style.removeProperty(name));
    };
  }, [ref]);
}
