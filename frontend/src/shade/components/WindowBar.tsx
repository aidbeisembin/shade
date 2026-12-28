// Кнопки окна на macOS в своей подложке: маленькая плитка-таблетка 72 × 26 px над
// сайдбаром (та же ширина, отступ 8 px от краёв окна и до сайдбара), цвет между фоном
// окна и плитками (.shade-window-strip). Кнопки окна (titleBarStyle Overlay) стоят в ней
// по центру. Размер кнопок зависит от SDK, которым собрано приложение: с SDK 26 группа 60 × 14 pt, её
// ставит trafficLightPosition в tauri.conf.json (x 14, y 23), со всех сторон по 6 pt. Релиз собирается
// с SDK 15, там группа 52 × 12 pt и своё место (x 17, y 19): по 10 pt с боков и по 7 сверху и снизу
// (scripts/release/build-config.sh). Колонка страницы справа идёт во всю высоту окна, полосы во всю
// ширину нет.
//
// Перетаскивание и двойной клик (развернуть или вернуть окно) делает сам Tauri по
// атрибуту data-tauri-drag-region (права core:window:allow-start-dragging и
// allow-internal-toggle-maximize в tauri.conf.json).
//
// Подложка видна только с классом .shade-titlebar-overlay (Tauri на macOS, window-theme.ts)
// и в браузере на заглушках; на Windows и Linux заголовок окна системный.
'use client';

export function WindowBar() {
  return <div data-tauri-drag-region aria-hidden className="shade-window-bar shade-window-strip hidden h-[26px] w-[72px] shrink-0 rounded-full [.shade-titlebar-overlay_&]:block" />;
}
