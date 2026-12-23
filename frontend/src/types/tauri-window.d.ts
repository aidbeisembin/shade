// Внутренний объект Tauri: есть только внутри окна приложения, в браузере его ставят заглушки.
interface Window {
  __TAURI_INTERNALS__?: unknown;
}
