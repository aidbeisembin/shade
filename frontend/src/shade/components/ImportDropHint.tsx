// Файл держат над окном: что будет, если отпустить. Вместо синей плашки оригинала по-английски
// (components/ImportAudio/ImportDropOverlay.tsx). Файл принимает app/layout.tsx.
'use client';

import { FORMATS } from '@/shade/components/ImportDialog';
import { ImportIcon } from '@/shade/components/ImportIcon';
import { useLang } from '@/shade/lib/lang';
import { t } from '@/shade/strings';

export function ImportDropHint({ visible }: { visible: boolean }) {
  useLang();
  if (!visible) return null;
  return (
    <div className="shade-dialog-overlay pointer-events-none fixed inset-0 z-[60] grid place-items-center p-4" data-shade="" data-state="open" role="status">
      <div className="shade-glass shade-glass-pop w-full max-w-lg rounded-tile p-6 text-card-foreground" data-state="open">
        <div className="shade-drop flex flex-col items-center gap-3 rounded-nested px-6 py-10 text-center" data-over="">
          <span className="flex size-12 items-center justify-center rounded-full bg-primary text-primary-foreground" aria-hidden>
            <ImportIcon className="size-5" />
          </span>
          <span className="text-[17px] font-semibold">{t('importDrop')}</span>
          <span className="text-xs text-muted-foreground">{FORMATS}</span>
        </div>
      </div>
    </div>
  );
}
