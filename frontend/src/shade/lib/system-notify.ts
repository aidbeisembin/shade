// Системное уведомление macOS через менеджер уведомлений ядра (show_notification): он
// учитывает согласие, «Не беспокоить» и настройки уведомлений. Нужно, когда человек в другом
// окне: карточку в Shade он не увидит (docs/ui/notifications.md, «Системные уведомления»).
'use client';

import { invoke } from '@tauri-apps/api/core';

/** Окно Shade не перед глазами: свёрнуто, скрыто в трей или за другим приложением. */
export function windowAway(): boolean {
  return typeof document !== 'undefined' && (document.visibilityState === 'hidden' || !document.hasFocus());
}

/** kind: 'stopped' идёт под настройкой «об остановке записи», 'error' под «о сбоях». */
export async function systemNotify(title: string, body: string, kind: 'stopped' | 'error' = 'stopped'): Promise<void> {
  try {
    await invoke('show_notification', {
      notification: {
        id: null,
        title,
        body,
        notification_type: kind === 'error' ? { SystemError: body } : 'RecordingStopped',
        priority: kind === 'error' ? 'High' : 'Normal',
        timeout: 'Default',
        icon: null,
        sound: false,
        actions: [],
      },
    });
  } catch (error) {
    console.info('[shade] Системное уведомление не показано:', error);
  }
}

/** Только когда окно не перед глазами. */
export function notifyIfAway(title: string, body: string, kind: 'stopped' | 'error' = 'stopped') {
  if (windowAway()) void systemNotify(title, body, kind);
}
