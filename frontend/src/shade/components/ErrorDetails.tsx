// Сворачиваемый исходный текст ошибки ядра: пригодится в отчёте об ошибке. copyable: кнопка
// «Скопировать» внутри (карточки итогов), чтобы приложить текст к отзыву.
import { t } from '@/shade/strings';
import { useLang } from '@/shade/lib/lang';
import { copyToClipboard } from '@/shade/lib/clipboard';
import { shadeToast } from '@/shade/lib/toasts';

export function ErrorDetails({ raw, copyable = false }: { raw: string; copyable?: boolean }) {
  useLang();
  if (!raw) return null;
  return (
    <details className="group text-sm">
      <summary className="inline-flex h-11 cursor-pointer select-none items-center rounded-full px-3 text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
        {t('details')}
      </summary>
      <pre className="mt-2 max-w-full select-text whitespace-pre-wrap break-words rounded-nested bg-muted p-4 font-mono text-xs text-muted-foreground">
        {raw}
      </pre>
      {copyable && (
        <button
          type="button"
          className="mt-2 inline-flex h-11 items-center rounded-full px-3 text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          onClick={async () => {
            const ok = await copyToClipboard(raw);
            if (ok) shadeToast.success(t('copied'));
            else shadeToast.error(t('copyFailed'));
          }}
        >
          {t('summaryCopyDetails')}
        </button>
      )}
    </details>
  );
}
