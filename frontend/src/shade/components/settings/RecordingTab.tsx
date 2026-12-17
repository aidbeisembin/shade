'use client';

// Настройки → Запись (чистка настроек 04.12.2026): микрофон, звук компьютера, папка с записями;
// «Сохранять звук» только если выключена. Своя вкладка вместо секции оригинала
// (components/RecordingSettings.tsx) поверх тех же команд ядра: get_recording_preferences,
// set_recording_preferences, get_audio_devices, open_recordings_folder. Формат и правила: lib/devices.ts.
//
// Отказы: настройки не прочитались - строки выключены и ничего не записывается (иначе умолчания
// затёрли бы выбор человека); список устройств не пришёл - выбор остаётся и показан; запись не
// сохранилась - на экране прежнее значение и «Не сохранилось». Во время записи устройства не меняются.

import { useCallback, useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { FolderOpen } from '@phosphor-icons/react';
import { useConfig } from '@/contexts/ConfigContext';
import { Button } from '@/shade/components/ui/button';
import { Skeleton } from '@/shade/components/ui/skeleton';
import { Switch } from '@/shade/components/ui/switch';
import { Row, Section, SelectField } from '@/shade/components/settings/kit';
import { deviceOptions, SYSTEM_DEFAULT, withDevice, type AudioDevice, type DeviceKind, type RecordingPrefs } from '@/shade/lib/devices';
import { useLang } from '@/shade/lib/lang';
import { useRecordingControls } from '@/shade/lib/recording-controls';
import { shadeToast } from '@/shade/lib/toasts';
import { t, tf } from '@/shade/strings';

const log = (message: string, extra?: unknown) => console.info('[shade] настройки записи:', message, extra ?? '');

function DeviceSelect({
  kind,
  devices,
  prefs,
  disabled,
  onChange,
}: {
  kind: DeviceKind;
  devices: readonly AudioDevice[];
  prefs: RecordingPrefs;
  disabled: boolean;
  onChange: (kind: DeviceKind, value: string) => void;
}) {
  useLang();
  const saved = kind === 'input' ? prefs.preferred_mic_device : prefs.preferred_system_device;
  const label = t(kind === 'input' ? 'micRow' : 'systemAudioRow');
  return (
    <SelectField aria-label={label} disabled={disabled} value={saved ?? SYSTEM_DEFAULT} onChange={(e) => onChange(kind, e.target.value)}>
      <option value={SYSTEM_DEFAULT}>{t('deviceSystemDefault')}</option>
      {deviceOptions(devices, kind, saved).map((o) => (
        <option key={o.value} value={o.value}>
          {o.missing ? tf('deviceMissing', { name: o.name }) : o.name}
        </option>
      ))}
    </SelectField>
  );
}

export function RecordingTab() {
  useLang();
  const { isRecording } = useRecordingControls();
  const { setSelectedDevices, storageLocations, loadPreferences } = useConfig();
  const [prefs, setPrefs] = useState<RecordingPrefs | null>(null);
  const [prefsError, setPrefsError] = useState<string | null>(null);
  const [devices, setDevices] = useState<AudioDevice[]>([]);
  const [devicesFailed, setDevicesFailed] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // «Сохранять звук» видна, если была выключена при открытии: включили - строка остаётся до ухода
  const [showSave, setShowSave] = useState(false);

  useEffect(() => {
    void loadPreferences();
    let alive = true;
    invoke<RecordingPrefs>('get_recording_preferences')
      .then((p) => {
        if (!alive) return;
        setPrefs(p);
        setShowSave(!p.auto_save);
      })
      .catch((error) => {
        log('не прочитались', error);
        if (alive) setPrefsError(String(error));
      });
    // Список перечитывается при каждом открытии вкладки: кнопка «Обновить» не нужна
    invoke<AudioDevice[]>('get_audio_devices')
      .then((list) => alive && setDevices(list))
      .catch((error) => {
        log('список устройств не пришёл', error);
        if (alive) setDevicesFailed(true);
      });
    return () => {
      alive = false;
    };
  }, [loadPreferences]);

  const save = useCallback(
    async (next: RecordingPrefs) => {
      if (!prefs) return;
      const before = prefs;
      setPrefs(next);
      setSaving(true);
      setSaveError(null);
      try {
        await invoke('set_recording_preferences', { preferences: next });
        // Как у оригинала: выбор устройства нужен и в памяти, иначе запись возьмёт прежний до перезапуска
        setSelectedDevices({ micDevice: next.preferred_mic_device, systemDevice: next.preferred_system_device });
      } catch (error) {
        log('не сохранились', error);
        setPrefs(before);
        setSaveError(String(error));
      } finally {
        setSaving(false);
      }
    },
    [prefs, setSelectedDevices],
  );

  const openFolder = async () => {
    try {
      await invoke('open_recordings_folder');
    } catch (error) {
      shadeToast.error(t('openFolderFailed'), { description: String(error) });
    }
  };

  const locked = isRecording || saving || !prefs;
  const deviceHint = (key: 'micRowHint' | 'systemAudioRowHint') => (devicesFailed ? t('devicesLoadFailed') : t(key));
  const folder = storageLocations?.recordings ?? prefs?.save_folder;

  return (
    <>
      <Section title={t('settingsSectionSound')}>
        {prefsError && (
          <p role="alert" className="py-2 text-sm font-medium text-foreground">
            {tf('recordingPrefsFailed', { error: prefsError })}
          </p>
        )}
        <Row title={t('micRow')} hint={deviceHint('micRowHint')}>
          {prefs ? <DeviceSelect kind="input" devices={devices} prefs={prefs} disabled={locked} onChange={(k, v) => void save(withDevice(prefs, k, v))} /> : <Skeleton className="h-12 w-full rounded-full" />}
        </Row>
        <Row title={t('systemAudioRow')} hint={deviceHint('systemAudioRowHint')}>
          {prefs ? <DeviceSelect kind="output" devices={devices} prefs={prefs} disabled={locked} onChange={(k, v) => void save(withDevice(prefs, k, v))} /> : <Skeleton className="h-12 w-full rounded-full" />}
        </Row>
        {isRecording && <p className="py-2 text-sm font-medium text-foreground">{t('settingsDevicesLocked')}</p>}
        {saveError && (
          <p role="alert" className="py-2 text-sm font-medium text-foreground">
            {tf('settingsSaveFailed', { error: saveError })}
          </p>
        )}
      </Section>
      <Section title={t('settingsSectionStorage')}>
        <Row
          title={t('recordingsFolder')}
          hint={folder ? <p className="break-all font-mono text-[13px]">{folder}</p> : <Skeleton className="mt-1 h-4 w-64 rounded-lg" />}
        >
          <Button variant="outline" onClick={() => void openFolder()}>
            <FolderOpen />
            {t('openFolder')}
          </Button>
        </Row>
        {showSave && prefs && (
          <Row title={t('autoSaveRow')} hint={t('autoSaveOffHint')}>
            <Switch checked={prefs.auto_save} disabled={saving} onCheckedChange={(v) => void save({ ...prefs, auto_save: v })} aria-label={t('autoSaveRow')} />
          </Row>
        )}
      </Section>
    </>
  );
}
