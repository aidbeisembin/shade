// Текстовая ссылка внутри строки (подпись карточки, строка настроек): синий цвет без подчёркивания,
// при наведении светлее/темнее, фокус кольцом. Правило: docs/ui/foundations.md, «Ссылки».
// Кнопки-пилюли - для действий; переход на страницу или к другому месту - только так.
export const SHADE_LINK =
  'cursor-pointer rounded-sm font-medium text-link no-underline transition-opacity hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';
