// «Импорт аудио и повторное распознавание» вышли из беты (чистка настроек 04.12.2026): вкладки
// «Бета» нет, функции видны всегда. Флаг оригинала `betaFeatures.importAndRetranscribe`
// (localStorage, types/betaFeatures.ts) по-прежнему проверяют файлы оригинала: окно импорта
// (contexts/ImportDialogContext), перетаскивание файла (app/layout.tsx). Их не меняем, поэтому у кого
// флаг выключен, Shade один раз включает его тем же ключом и в том же формате; включённый не трогает.
// Так и описан выход функции из беты в самом types/betaFeatures.ts.
import { loadBetaFeatures, saveBetaFeatures } from '@/types/betaFeatures';

export interface GraduationDeps {
  enabled: () => boolean;
  enable: () => void;
  log: (message: string) => void;
}

/** true: флаг был выключен и включён сейчас. */
export function graduateImport(deps: GraduationDeps): boolean {
  const { enabled, enable, log } = deps;
  if (enabled()) return false;
  enable();
  log('импорт и «Распознать заново» вышли из беты: флаг снова включён');
  return true;
}

/** При запуске, до монтирования ConfigProvider (app/layout.tsx): он прочитает уже включённый флаг. Синхронно. */
export function graduateImportOnStart(): void {
  if (typeof window === 'undefined') return;
  graduateImport({
    enabled: () => loadBetaFeatures().importAndRetranscribe,
    enable: () => saveBetaFeatures({ ...loadBetaFeatures(), importAndRetranscribe: true }),
    log: (m) => console.info('[shade]', m),
  });
}
