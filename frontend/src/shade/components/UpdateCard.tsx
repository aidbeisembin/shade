// Карточка обновления сверху по центру окна (TopNotice, RecordDock ставит её туда; решение
// владельца 10.12.2026), одним устройством сообщения (ui/notice.tsx). Без таймера. Когда она видна и что делает «Обновить»:
// lib/updates.ts (во время записи не показывается, сбой фоновой проверки молчит).
//  - ready: «Обновление X» / «Встречи и настройки останутся · Что нового» (тихая ссылка на страницу
//    выпуска на лендинге, lib/whats-new-link.ts), одна кнопка «Обновить» и крестик;
//  - installing: та же карточка, крутилка в кнопке «Обновляю…», без крестика;
//  - failed: только после нажатия «Обновить»: «Не получилось обновить» / «Текущая версия на
//    месте», role="alert", крестик.
'use client';

import { Notice, NoticeButton } from '@/shade/components/ui/notice';
import type { UpdatePhase } from '@/shade/lib/updates';
import { invoke } from '@tauri-apps/api/core';
import { getLang, useLang } from '@/shade/lib/lang';
import { shadeToast } from '@/shade/lib/toasts';
import { whatsNewUrl } from '@/shade/lib/whats-new-link';
import { t, tf } from '@/shade/strings';

type Shown = Extract<UpdatePhase, { kind: 'ready' | 'installing' | 'failed' }>;

export function isShownUpdate(p: UpdatePhase): p is Shown {
  return p.kind === 'ready' || p.kind === 'installing' || p.kind === 'failed';
}

/** Страница выпуска в браузере: что изменилось, до нажатия «Обновить». */
function openWhatsNew(version: string) {
  invoke('open_external_url', { url: whatsNewUrl(version, getLang()) }).catch((error) => shadeToast.error(t('openLinkFailed'), { description: String(error) }));
}

export function UpdateCard({ phase, onUpdate, onClose }: { phase: Shown; onUpdate: () => void; onClose: () => void }) {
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
      title={failed ? t('updateFailed') : tf('updateAvailable', { version: phase.version })}
      hint={
        failed || installing ? (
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
              className="shrink-0 cursor-pointer rounded-sm text-muted-foreground underline decoration-current/40 underline-offset-2 transition-colors hover:text-foreground hover:decoration-current focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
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
