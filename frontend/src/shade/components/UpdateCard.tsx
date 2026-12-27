// Карточка обновления в стопке уведомлений (UpdateNotice.tsx ставит её по нажатию на значок в боковой
// колонке), одним устройством сообщения (ui/notice.tsx). Без таймера. Что делает «Обновить»:
// lib/updates.ts.
//  - ready: «Вышло обновление» (без номера сборки: человеку он ничего не говорит, решение владельца
//    25.12.2026; номер есть в «О программе» и на странице «Что нового») / «Встречи и настройки останутся · Что нового» (тихая ссылка на страницу
//    выпуска на лендинге, lib/whats-new-link.ts; у ранней версии её нет), одна кнопка «Обновить» и крестик;
//  - installing: та же карточка, крутилка в кнопке «Обновляю…», без крестика;
//  - failed: только после нажатия «Обновить»: «Не получилось обновить» / «Текущая версия на
//    месте», role="alert", крестик.
'use client';

import { Notice, NoticeButton } from '@/shade/components/ui/notice';
import type { UpdatePhase } from '@/shade/lib/updates';
import { invoke } from '@tauri-apps/api/core';
import { getLang, useLang } from '@/shade/lib/lang';
import { shadeToast } from '@/shade/lib/toasts';
import { hasReleasePage, whatsNewUrl } from '@/shade/lib/whats-new-link';
import { SHADE_LINK } from '@/shade/lib/link';
import { cn } from '@/shade/lib/utils';
import { t } from '@/shade/strings';

export type ShownUpdate = Extract<UpdatePhase, { kind: 'ready' | 'installing' | 'failed' }>;

export function isShownUpdate(p: UpdatePhase): p is ShownUpdate {
  return p.kind === 'ready' || p.kind === 'installing' || p.kind === 'failed';
}

/** Страница выпуска в браузере: что изменилось, до нажатия «Обновить». */
function openWhatsNew(version: string) {
  invoke('open_external_url', { url: whatsNewUrl(version, getLang()) }).catch((error) => shadeToast.error(t('openLinkFailed'), { description: String(error) }));
}

export function UpdateCard({ phase, onUpdate, onClose }: { phase: ShownUpdate; onUpdate: () => void; onClose: () => void }) {
  useLang();
  const failed = phase.kind === 'failed';
  const installing = phase.kind === 'installing';
  return (
    <Notice
      role={failed ? 'alert' : 'status'}
      aria-live="polite"
      data-shade-update={phase.kind}
      className="w-full"
      icon={failed ? 'problem' : 'update'}
      tone={failed ? 'error' : 'neutral'}
      title={failed ? t('updateFailed') : t('updateAvailable')}
      hint={
        failed || installing || !hasReleasePage(phase.version) ? (
          t(failed ? 'updateFailedHint' : 'updateHint')
        ) : (
          // «Что нового» тихой ссылкой в подписи: главное действие одно - «Обновить»
          <span className="flex min-w-0 items-baseline gap-1.5">
            <span className="truncate">{t('updateHint')}</span>
            <span aria-hidden className="shrink-0">·</span>
            <button
              type="button"
              data-whats-new
              onClick={() => openWhatsNew(phase.version)}
              className={cn('shrink-0', SHADE_LINK, 'font-normal')}
            >
              {t('updateWhatsNew')}
            </button>
          </span>
        )
      }
      hintTitle={failed ? undefined : t('updateHint')}
      actions={
        failed ? undefined : (
          <NoticeButton action={{ label: installing ? t('updateInstalling') : t('updateAction'), onClick: onUpdate }} disabled={installing} busy={installing} />
        )
      }
      onClose={installing ? undefined : onClose}
      closeLabel={t('close')}
    />
  );
}
