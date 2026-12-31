// Созвоны: команды ядра (src-tauri/src/call_detect) и имена программ. Когда показать плашку,
// решает ядро; здесь только то, что нужно окнам. Без React.

import { invoke } from '@tauri-apps/api/core';
import { t, tf, type StringKey } from '@/shade/strings';

/** Что показывает плашка (runtime.rs, View). */
export type CallView =
  | { kind: 'offer'; app: string }
  | { kind: 'starting'; app: string }
  | { kind: 'timer'; app: string }
  | { kind: 'ending'; left: number }
  | { kind: 'failed'; reason: string };

export type LoginItem = 'off' | 'on' | 'needs-approval' | 'unavailable';

export interface CallSettings {
  /** macOS 14 и новее. */
  supported: boolean;
  enabled: boolean;
  /** «Не спрашивать для …»: id программ. */
  muted: string[];
  loginItem: LoginItem;
}

/** Имена, которые в русском не склоняются. id те же, что в apps.rs. */
const PLAIN: Record<string, string> = {
  zoom: 'Zoom',
  teams: 'Teams',
  telegram: 'Telegram',
  whatsapp: 'WhatsApp',
  facetime: 'FaceTime',
  slack: 'Slack',
  discord: 'Discord',
  webex: 'Webex',
  chrome: 'Chrome',
  edge: 'Edge',
  arc: 'Arc',
  dia: 'Dia',
  brave: 'Brave',
  opera: 'Opera',
  vivaldi: 'Vivaldi',
  comet: 'Comet',
  chromium: 'Chromium',
  safari: 'Safari',
  firefox: 'Firefox',
};

const DECLINED: Record<string, { name: StringKey; in: StringKey; for: StringKey }> = {
  yandex: { name: 'callAppYandex', in: 'callAppYandexIn', for: 'callAppYandexFor' },
  telemost: { name: 'callAppTelemost', in: 'callAppTelemostIn', for: 'callAppTelemostFor' },
};

/** Имя программы: само, «в …» и «для …». */
export function callApp(id: string, form: 'name' | 'in' | 'for' = 'name'): string {
  const declined = DECLINED[id];
  return declined ? t(declined[form]) : (PLAIN[id] ?? id);
}

export const CALL_APP_IDS = [...Object.keys(PLAIN), ...Object.keys(DECLINED)];

export const offerTitle = (id: string) => tf('callOfferTitle', { app: callApp(id, 'in') });
export const muteLabel = (id: string) => tf('callMute', { app: callApp(id, 'for') });

const REASONS: Record<string, StringKey> = {
  'no-model': 'callFailedNoModel',
  'model-downloading': 'callFailedDownloading',
  'mic-denied': 'callFailedMic',
  'no-microphone': 'callFailedNoMic',
};

/** Почему запись не началась. Незнакомая причина: общий текст, подробности в окне Shade. */
export const failedHint = (reason: string) => t(REASONS[reason] ?? 'callFailedOther');

export const callSettings = () => invoke<CallSettings>('calls_settings');
export const setCallsEnabled = (enabled: boolean) => invoke<CallSettings>('calls_set_enabled', { enabled });
export const unmuteCall = (id: string) => invoke<CallSettings>('calls_unmute', { id });
export const setLoginItem = (on: boolean) => invoke<CallSettings>('calls_set_login_item', { on });
