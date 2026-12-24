// Угол (CornerStack) стоит в правом нижнем углу колонки страницы, низ на одной линии с низом
// дока записи (RecordDock: кнопка записи, капсула, итог, карточки про микрофон). Ширина угла не
// больше CORNER_WIDTH (по самой длинной строке с кнопкой, ru и en, docs/ui/notifications.md) и не
// больше места справа от содержимого дока: карточки не упираются в кнопку записи и не оставляют
// пустоты под собой (решение владельца 21.11.2026). Если сбоку меньше CORNER_MIN, стек
// поднимается над доком на 8 px (--tile-gap), оставаясь справа, во всю ширину угла: друг на
// друга док и угол не ложатся ни при какой ширине окна.
//
// RecordDock меряет себя и пишет в :root переменные, стиль угла в globals.css (.shade-corner)
// их читает:
//   --shade-stack-right   от правого края окна до правого края колонки дока;
//   --shade-stack-w       ширина колонки дока;
//   --shade-stack-bottom  от низа окна до низа дока;
//   --shade-toast-w       ширина угла;
//   --shade-stack-lift    высота содержимого дока плюс зазор, если угол не помещается сбоку; иначе 0.
// Подъём идёт через transform (translateY) с плавным переходом: когда карточка дока уходит или
// появляется, угол сдвигается плавно, без скачков раскладки.
'use client';

import { useEffect, useLayoutEffect, type RefObject } from 'react';

/** Зазор между доком и углом и между карточками угла, как между плитками (--tile-gap). */
export const STACK_GAP = 8;

/**
 * Ширина угла, px (--shade-toast-w). Самая длинная строка с кнопкой: «Доступна версия
 * 0.5.0-beta.2» 243 px + «Обновить» 99 px + круг, крестик, зазоры и поля 148 px = 490 px
 * (замер шрифтом приложения, docs/ui/notifications.md). Было до 400 px со сжатием до 360.
 */
export const CORNER_WIDTH = 500;

/**
 * Карточка обновления сверху: полная версия в заголовке, подпись со ссылкой «Что нового» и кнопка
 * «Обновить» в одну строку на обоих языках. Уже - кнопка второй строкой (globals.css, @container 619px).
 */
export const TOP_WIDTH = 620;
/** Прежнее имя ширины (тесты и стили). */
export const TOAST_WIDTH = CORNER_WIDTH;

/**
 * Уже этого сбоку от дока угол не сужается, а поднимается над доком: заголовок самой длинной
 * карточки («Восстановлена после сбоя», «Доступна версия X») в одну строку, действие под ним.
 */
export const CORNER_MIN = 360;

/** Зазор сбоку между содержимым дока и углом (с запасом на ореол кнопки записи). */
export const SIDE_GAP = 24;

/** Отступ угла от правого края колонки, как поле дока (px-4). */
export const TOAST_EDGE = 16;

/**
 * Правый край видимого содержимого в строке дока: обёртки на всю ширину (w-full) не в счёт,
 * берётся первый вложенный элемент уже колонки.
 */
function contentRight(el: HTMLElement, full: number): number {
  let node: HTMLElement = el;
  while (node.offsetWidth >= full - 1 && node.firstElementChild instanceof HTMLElement) {
    node = node.firstElementChild;
  }
  return node.getBoundingClientRect().right;
}

/**
 * Ширина угла и нужен ли подъём над доком (чистая функция для теста). rights: правые края
 * содержимого строк дока; пустой список, если в доке пусто. Сбоку от дока угол сужается до
 * свободного места, но не уже CORNER_MIN; меньше - подъём во всю ширину.
 */
export function cornerLayout(columnRight: number, columnWidth: number, rights: number[]): { width: number; lift: boolean } {
  const full = Math.max(0, Math.min(CORNER_WIDTH, columnWidth - 2 * TOAST_EDGE));
  if (rights.length === 0) return { width: full, lift: false };
  const free = Math.floor(columnRight - TOAST_EDGE - (Math.max(...rights) + SIDE_GAP));
  if (free >= Math.min(CORNER_MIN, full)) return { width: Math.min(full, free), lift: false };
  return { width: full, lift: true };
}

// --- карточка обновления сверху по центру окна (TopNotice, решение владельца 10.12.2026) --------

/** Левая колонка окна с кнопками окна macOS (светофор) и сайдбаром, px (docs/ui/frame.md). */
export const WINDOW_RAIL = 72;
/** Отступ карточки сверху: на высоте кнопок окна, но рядом с ними, а не поверх. */
export const TOP_OFFSET = 12;

/**
 * Ширина и левый край карточки сверху (чистая функция для теста). По центру окна; по бокам не
 * ближе WINDOW_RAIL + TOAST_EDGE к краю, чтобы не лечь на светофор слева и оставаться по центру;
 * не шире CORNER_WIDTH. Окно 640 (минимум): 464 px, действие под текстом (как узкий угол).
 */
export function topNoticeLayout(viewportWidth: number): { width: number; left: number } {
  const side = WINDOW_RAIL + TOAST_EDGE;
  const width = Math.max(0, Math.min(TOP_WIDTH, viewportWidth - 2 * side));
  return { width, left: Math.round((viewportWidth - width) / 2) };
}

/**
 * Список угла (.shade-corner-list в globals.css) по своему правилу заходит на 8 px выше, чем его
 * max-height: «+ 32px» при поле 24 px под тень. Видимый верх угла = резерв минус это.
 */
export const CORNER_LIST_OVERHANG = 8;

/**
 * Сколько места сверху держит карточка обновления (--shade-top-reserve, вычитается из max-height
 * списка угла): угол не поднимается выше её низа плюс STACK_GAP, даже раскрытый, и друг друга
 * они не закрывают. Нет карточки: 0.
 */
export function topReserve(cardHeight: number): number {
  return cardHeight > 0 ? TOP_OFFSET + Math.ceil(cardHeight) + STACK_GAP + CORNER_LIST_OVERHANG : 0;
}

/** Самый высокий видимый край угла (y от верха окна) при резерве сверху: для теста «не закрывают друг друга». */
export function cornerVisibleTop(reserve: number): number {
  return reserve - CORNER_LIST_OVERHANG;
}

const useIsoLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

const VARS = ['--shade-stack-right', '--shade-stack-w', '--shade-stack-bottom', '--shade-toast-w', '--shade-stack-lift'] as const;

let last = '';

function write(section: HTMLElement) {
  const rect = section.getBoundingClientRect();
  // Верх содержимого по раскладке (offsetTop), а не по getBoundingClientRect: у появляющихся
  // и уходящих элементов идёт transform, он не должен сдвигать стопку
  let top = section.offsetHeight;
  const rights: number[] = [];
  for (const child of Array.from(section.children) as HTMLElement[]) {
    if (child.offsetHeight > 0) {
      top = Math.min(top, child.offsetTop);
      rights.push(contentRight(child, section.offsetWidth));
    }
  }
  const content = section.offsetHeight - top;
  const corner = cornerLayout(rect.right, rect.width, content > 0 ? rights : []);
  const values = [
    `${Math.max(0, Math.round(window.innerWidth - rect.right))}px`,
    `${Math.round(rect.width)}px`,
    `${Math.max(0, Math.round(window.innerHeight - rect.bottom))}px`,
    `${corner.width}px`,
    `${corner.lift ? Math.round(content + STACK_GAP) : 0}px`,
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
  // После каждой отрисовки: уходящая копия карточки и новые элементы
  useIsoLayoutEffect(() => {
    if (ref.current) write(ref.current);
  });

  useEffect(() => {
    const section = ref.current;
    if (!section) return;
    const update = () => write(section);
    // Запись в следующем кадре: ширина угла, поставленная прямо в ответе наблюдателя, меняет
    // карточки, за которыми следят другие наблюдатели, и WebKit писал в журнал «ResizeObserver
    // loop completed with undelivered notifications» при каждом изменении окна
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
