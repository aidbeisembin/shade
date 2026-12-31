'use client';

// «Созвоны» во вкладке «Общие»: предлагать ли запись, программы «не спрашивать» с возвратом и
// «Открывать при входе». Правда у ядра (calls.json и список объектов входа macOS), своего
// хранилища нет. Сохраняется сразу; не сохранилось - на экране прежнее значение.

import { useCallback, useEffect, useState } from 'react';
import { Button } from '@/shade/components/ui/button';
import { Skeleton } from '@/shade/components/ui/skeleton';
import { Switch } from '@/shade/components/ui/switch';
import { Row, Section } from '@/shade/components/settings/kit';
import { callSettings, muteLabel, setCallsEnabled, setLoginItem, unmuteCall, type CallSettings } from '@/shade/lib/calls';
import { useLang } from '@/shade/lib/lang';
import { subscribe } from '@/shade/lib/tauri-events';
import { shadeToast } from '@/shade/lib/toasts';
import { t } from '@/shade/strings';

/** Только в разработке, без ядра: ?calls=on|muted|old|approval (docs/ui/calls.md). */
function preview(): CallSettings | null {
  if (process.env.NODE_ENV !== 'development' || typeof window === 'undefined') return null;
  const kind = new URLSearchParams(window.location.search).get('calls');
  if (!kind) return null;
  return {
    supported: kind !== 'old',
    enabled: true,
    muted: kind === 'muted' ? ['zoom', 'yandex'] : [],
    loginItem: kind === 'approval' ? 'needs-approval' : 'off',
  };
}

export function CallsSection() {
  useLang();
  const [state, setState] = useState<CallSettings | null>(null);
  const [missing, setMissing] = useState(false);

  const load = useCallback(() => {
    const fake = preview();
    if (fake) return setState(fake);
    callSettings()
      .then(setState)
      .catch(() => setMissing(true));
  }, []);

  useEffect(() => {
    load();
    // «Не спрашивать» нажали на плашке; автозапуск могли сменить в Системных настройках
    window.addEventListener('focus', load);
    const off = subscribe('call-rules', load);
    return () => {
      window.removeEventListener('focus', load);
      off();
    };
  }, [load]);

  const save = (change: Promise<CallSettings>) => {
    change.then(setState).catch((error) => shadeToast.error(t('saveFailed'), { description: String(error) }));
  };

  // Не macOS или ядро без этой функции: раздела нет
  if (missing) return null;
  const login = state?.loginItem;

  return (
    <Section title={t('callsSection')}>
      <Row title={t('callsRow')} hint={state && !state.supported ? t('callsUnsupported') : t('callsHint')}>
        {state ? (
          <Switch
            checked={state.supported && state.enabled}
            disabled={!state.supported}
            onCheckedChange={(on) => save(setCallsEnabled(on))}
            aria-label={t('callsRow')}
          />
        ) : (
          <Skeleton data-switch-slot className="h-6 w-11 rounded-full" />
        )}
      </Row>
      {state?.supported &&
        state.enabled &&
        state.muted.map((id) => (
          <Row key={id} title={muteLabel(id)}>
            <Button variant="outline" onClick={() => save(unmuteCall(id))}>
              {t('callsReturn')}
            </Button>
          </Row>
        ))}
      {login && login !== 'unavailable' && (
        <Row title={t('loginItemRow')} hint={login === 'needs-approval' ? t('loginItemApproval') : t('loginItemHint')}>
          <Switch checked={login !== 'off'} onCheckedChange={(on) => save(setLoginItem(on))} aria-label={t('loginItemRow')} />
        </Row>
      )}
    </Section>
  );
}
