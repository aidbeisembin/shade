// Настройки → Запись (чистка настроек 04.12.2026, таблица случаев PR #79): микрофон, звук компьютера,
// «Сохранять звук». Формат хранения оригинала: «<имя> (input|output)», null = как в macOS. bun test src/shade.
import { describe, expect, test } from 'bun:test';
import { deviceName, deviceOptions, deviceValue, showAutoSave, SYSTEM_DEFAULT, withDevice, type RecordingPrefs } from './devices';

const DEVICES = [
  { name: 'Встроенный микрофон', device_type: 'Input' as const },
  { name: 'USB-гарнитура', device_type: 'Input' as const },
  { name: 'Системный звук', device_type: 'Output' as const },
  { name: 'USB-гарнитура', device_type: 'Input' as const }, // ядро прислало дважды
];
const PREFS: RecordingPrefs = { save_folder: '/r', auto_save: true, file_format: 'mp4', preferred_mic_device: null, preferred_system_device: null };

describe('пункты выбора устройства', () => {
  test('микрофоны и выходы отдельно, без повторов, значение в формате оригинала', () => {
    expect(deviceOptions(DEVICES, 'input', null)).toEqual([
      { value: 'Встроенный микрофон (input)', name: 'Встроенный микрофон', missing: false },
      { value: 'USB-гарнитура (input)', name: 'USB-гарнитура', missing: false },
    ]);
    expect(deviceOptions(DEVICES, 'output', null).map((o) => o.value)).toEqual(['Системный звук (output)']);
  });
  test('выбранное подключено: отмечено как есть', () => {
    const list = deviceOptions(DEVICES, 'input', 'USB-гарнитура (input)');
    expect(list.filter((o) => o.missing)).toEqual([]);
  });
  test('выбранное не подключено: остаётся выбранным с пометкой, а не сбрасывается', () => {
    const list = deviceOptions(DEVICES, 'input', 'AirPods (input)');
    expect(list[0]).toEqual({ value: 'AirPods (input)', name: 'AirPods', missing: true });
  });
  test('список устройств не пришёл: выбор всё равно показан', () => {
    expect(deviceOptions([], 'output', 'Кабель (output)')).toEqual([{ value: 'Кабель (output)', name: 'Кабель', missing: true }]);
  });
  test('имя из значения', () => {
    expect(deviceName(deviceValue('Mic (Pro)', 'input'))).toBe('Mic (Pro)');
  });
});

describe('что уходит в set_recording_preferences', () => {
  test('выбрали устройство: поле устройства, остальное как было', () => {
    expect(withDevice(PREFS, 'input', 'USB-гарнитура (input)')).toEqual({ ...PREFS, preferred_mic_device: 'USB-гарнитура (input)' });
    expect(withDevice(PREFS, 'output', 'Системный звук (output)')).toEqual({ ...PREFS, preferred_system_device: 'Системный звук (output)' });
  });
  test('«Как в macOS»: null', () => {
    const chosen = { ...PREFS, preferred_mic_device: 'USB (input)' };
    expect(withDevice(chosen, 'input', SYSTEM_DEFAULT).preferred_mic_device).toBeNull();
  });
});

describe('«Сохранять звук» видна только выключенной', () => {
  test('включена или настройки не прочитались: строки нет', () => {
    expect(showAutoSave(PREFS)).toBe(false);
    expect(showAutoSave(null)).toBe(false);
  });
  test('выключена: строка есть', () => {
    expect(showAutoSave({ ...PREFS, auto_save: false })).toBe(true);
  });
});
