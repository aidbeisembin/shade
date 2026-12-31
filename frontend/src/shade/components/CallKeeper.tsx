'use client';

// Без разметки: созвоны в главном окне (app/layout.tsx). Плашку показывает и убирает ядро
// (src-tauri/src/call_detect), здесь четыре дела:
//  1. «Записать» на плашке или в строке меню: обычный старт записи, окно не открывается. Не
//     началась - причина уходит плашке, карточка с ней стоит и в окне, как всегда.
//  2. Статистика: показана, записали, закрыли.
//  3. Созвон закончился, ответа не было: обычная остановка с сохранением.
//  4. «Открывать Shade при входе?» один раз, после первой записи из плашки.

import { useEffect, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { corner } from '@/shade/lib/corner';
import { setLoginItem } from '@/shade/lib/calls';
import { useLang } from '@/shade/lib/lang';
import { useRecordingControls } from '@/shade/lib/recording-controls';
import { CALL_ANSWERS, track, type CallAnswer } from '@/shade/lib/stats';
import { subscribe } from '@/shade/lib/tauri-events';
import { shadeToast } from '@/shade/lib/toasts';
import { t } from '@/shade/strings';

const LOGIN_CARD = 'call-login-item';

function offerLoginItem() {
  void invoke('calls_login_offered').catch(() => undefined);
  corner.show({
    id: LOGIN_CARD,
    timeout: null,
    view: {
      icon: 'info',
      title: t('loginOfferTitle'),
      hint: t('loginOfferHint'),
      action: {
        label: t('loginOfferAction'),
        onClick: () => {
          corner.dismiss(LOGIN_CARD);
          setLoginItem(true)
            .then((s) => {
              if (s.loginItem === 'on') shadeToast.success(t('loginOfferDone'));
              else shadeToast.error(t('saveFailed'), { description: t('loginItemApproval') });
            })
            .catch((error) => shadeToast.error(t('saveFailed'), { description: String(error) }));
        },
      },
    },
  });
}

export function CallKeeper() {
  const lang = useLang();
  const controls = useRecordingControls();
  const start = useRef(controls.start);
  start.current = controls.start;
  const stop = useRef(controls.stop);
  stop.current = controls.stop;

  // Окно готово начинать запись, подпись пункта в строке меню на языке интерфейса. На заглушках
  // и на других системах команды нет
  useEffect(() => {
    invoke('calls_ready', { recordLabel: t('callRecordMenu') }).catch((error) => console.info('[shade] созвоны недоступны:', error));
  }, [lang]);

  useEffect(() => {
    const offs = [
      subscribe('call-record', () => {
        void (async () => {
          const problem = await start.current();
          if (problem === 'busy') return;
          const on = await invoke<boolean>('is_recording').catch(() => false);
          if (!on) await invoke('calls_start_failed', { reason: problem?.kind ?? 'other' }).catch(() => undefined);
        })();
      }),
      subscribe('call-stop', () => void stop.current()),
      subscribe<CallAnswer>('call-stat', (e) => {
        if (CALL_ANSWERS.includes(e.payload)) track('app_call_offer', { answer: e.payload });
      }),
      subscribe('call-login-offer', offerLoginItem),
    ];
    return () => offs.forEach((off) => off());
  }, []);

  // Запись шла под страховкой, а с микрофона одни нули: она уже остановлена без сохранения
  const zeros = controls.blocker?.kind === 'mic-denied' && controls.blocker.zeros === true;
  useEffect(() => {
    if (zeros) void invoke('calls_start_failed', { reason: 'mic-denied' }).catch(() => undefined);
  }, [zeros]);

  return null;
}
