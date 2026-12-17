// Микрофон и звук компьютера в Настройки → Запись (чистка настроек 04.12.2026). Формат хранения
// оригинала (`get_recording_preferences` / `set_recording_preferences`, components/DeviceSelection):
// `preferred_mic_device` = «<имя> (input)», `preferred_system_device` = «<имя> (output)», null = как в macOS.
//
// Отличие от оригинала: выбранное устройство, которого сейчас нет (гарнитура не подключена),
// не сбрасывается на «как в macOS», а остаётся выбранным с пометкой «не подключено». Оригинал
// при открытии вкладки сам переписывал выбор, и человек терял его, просто заглянув в настройки.
// Что делает ядро, если устройства нет при начале записи, решает ядро (берёт системное).

export type DeviceKind = 'input' | 'output';

export interface AudioDevice {
  name: string;
  device_type: 'Input' | 'Output';
}

export interface RecordingPrefs {
  save_folder: string;
  auto_save: boolean;
  file_format: string;
  preferred_mic_device: string | null;
  preferred_system_device: string | null;
}

/** Значение пункта: «как в macOS». В хранилище это null. */
export const SYSTEM_DEFAULT = '';

export const deviceValue = (name: string, kind: DeviceKind) => `${name} (${kind})`;

/** Имя устройства из сохранённого значения: «USB (input)» → «USB». */
export function deviceName(value: string): string {
  return value.replace(/ \((?:input|output)\)$/, '');
}

export interface DeviceOption {
  value: string;
  name: string;
  /** Выбрано раньше, сейчас не подключено. */
  missing: boolean;
}

/** Пункты выбора: «как в macOS» отдельно, дальше устройства; сохранённое отсутствующее первым после него. */
export function deviceOptions(devices: readonly AudioDevice[], kind: DeviceKind, saved: string | null): DeviceOption[] {
  const type = kind === 'input' ? 'Input' : 'Output';
  const seen = new Set<string>();
  const list: DeviceOption[] = [];
  for (const d of devices) {
    if (d.device_type !== type) continue;
    const value = deviceValue(d.name, kind);
    if (seen.has(value)) continue;
    seen.add(value);
    list.push({ value, name: d.name, missing: false });
  }
  if (saved && !seen.has(saved)) list.unshift({ value: saved, name: deviceName(saved), missing: true });
  return list;
}

/** Новые настройки записи с выбранным устройством; остальные поля как были. */
export function withDevice(prefs: RecordingPrefs, kind: DeviceKind, value: string): RecordingPrefs {
  const stored = value === SYSTEM_DEFAULT ? null : value;
  return kind === 'input' ? { ...prefs, preferred_mic_device: stored } : { ...prefs, preferred_system_device: stored };
}

/** «Сохранять звук» видна, только когда выключена: включённую менять незачем (таблица PR #79). */
export const showAutoSave = (prefs: RecordingPrefs | null) => prefs !== null && !prefs.auto_save;
