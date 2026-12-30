// Переход внутри окна на встречу или в настройки (адрес меняется на месте, in-place-router.tsx).
//
// Во время записи главная показывает транскрипт, что бы ни стояло в адресе. Поэтому переход сообщает о
// себе событием: ShadeRecordingControls убирает экран записи (запись идёт дальше, капсула на месте).
// Без этого «Настройки» и «Настройки распознавания» меняли только адрес (владелец 28.12.2026).

export const PAGE_OPENED_EVENT = 'shade:page-opened';

/** Адрес ведёт на страницу поверх списка: встреча или настройки. */
export function isInnerPage(href: string): boolean {
  const at = href.indexOf('?');
  if (at < 0) return false;
  const params = new URLSearchParams(href.slice(at + 1).split('#')[0]);
  return params.get('view') === 'settings' || params.has('id');
}

export function announcePage(href: string) {
  if (isInnerPage(href)) window.dispatchEvent(new Event(PAGE_OPENED_EVENT));
}

/** Настройки Shade на нужной вкладке. */
export function openSettingsTab(tab: string) {
  const href = `/?view=settings&tab=${tab}`;
  window.history.pushState(null, '', href);
  window.scrollTo({ top: 0 });
  announcePage(href);
}
