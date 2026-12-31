'use client';

// Плашка созвона: содержимое отдельного окна (src/pages/call.tsx, окно и место на экране -
// src-tauri/src/call_detect/panel.rs). Что показать, решает ядро и присылает событием call-view;
// страница рисует, сообщает свой размер (call_size) и нажатие (call_answer). Подложка тянется за
// окном, поэтому сжатие до таймера рисует само окно.
// Предпросмотр в браузере, только в разработке: /call?state=offer|starting|timer|paused|ending|failed&app=zoom

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { BRAND_MARK_SRC } from '@/shade/components/BrandMark';
import { DotsThreeIcon } from '@/shade/components/icons';
import { Button } from '@/shade/components/ui/button';
import { CLOSE_BUTTON, CloseGlyph } from '@/shade/components/ui/close-button';
import { NOTICE_ACTION, NOTICE_HINT, NOTICE_SECONDARY, NOTICE_TITLE, NoticeGlyph, NoticeMark } from '@/shade/components/ui/notice';
import { failedHint, muteLabel, offerTitle, type CallView } from '@/shade/lib/calls';
import { formatTimer } from '@/shade/lib/format';
import { initLang, onStorage, useLang } from '@/shade/lib/lang';
import { subscribe } from '@/shade/lib/tauri-events';
import { cn } from '@/shade/lib/utils';
import { t, tf } from '@/shade/strings';

type Answer = 'record' | 'close' | 'open' | 'keep';

interface Clock {
  seconds: number;
  paused: boolean;
}

function preview(): { view: CallView; clock: Clock } | null {
  if (process.env.NODE_ENV !== 'development') return null;
  const query = new URLSearchParams(window.location.search);
  const state = query.get('state');
  const app = query.get('app') ?? 'zoom';
  const clock = { seconds: 754, paused: state === 'paused' };
  if (state === 'offer' || state === 'starting' || state === 'timer') return { view: { kind: state, app }, clock };
  if (state === 'paused') return { view: { kind: 'timer', app }, clock };
  if (state === 'ending') return { view: { kind: 'ending', left: 10 }, clock };
  if (state === 'failed') return { view: { kind: 'failed', reason: query.get('reason') ?? 'no-model' }, clock };
  return null;
}

const send = (command: string, args?: Record<string, unknown>) =>
  void invoke(command, args).catch((error) => console.warn(`[shade] плашка, ${command}:`, error));

const answer = (value: Answer) => send('call_answer', { answer: value });

function title(view: CallView): string {
  if (view.kind === 'failed') return t('callFailedTitle');
  if (view.kind === 'ending') return t('callEndedTitle');
  return view.kind === 'offer' ? offerTitle(view.app) : t('callStarting');
}

function hint(view: CallView): string {
  if (view.kind === 'failed') return failedHint(view.reason);
  return view.kind === 'ending' ? tf('callEndedHint', { n: String(view.left) }) : t('callOfferHint');
}

export function CallPill() {
  useLang();
  const [view, setView] = useState<CallView | null>(null);
  const [clock, setClock] = useState<Clock>({ seconds: 0, paused: false });
  const box = useRef<HTMLDivElement>(null);
  const live = useRef(true);

  useEffect(() => {
    initLang();
    window.addEventListener('storage', onStorage);
    const fake = preview();
    if (fake) {
      live.current = false;
      setView(fake.view);
      setClock(fake.clock);
      return () => window.removeEventListener('storage', onStorage);
    }
    // Событие новее ответа на запрос: запоздавший ответ его не перебивает
    let told = false;
    const off = subscribe<CallView | null>('call-view', (e) => {
      told = true;
      setView(e.payload);
    });
    invoke<CallView | null>('call_view')
      .then((v) => {
        if (!told) setView(v);
      })
      .catch((error) => console.warn('[shade] плашка, call_view:', error));
    return () => {
      off();
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  // Окно ровно по содержимому: первый размер его и показывает
  const kind = view?.kind;
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || !kind || !live.current) return;
    const tell = () => send('call_size', { width: Math.ceil(el.offsetWidth), height: Math.ceil(el.offsetHeight) });
    const watcher = new ResizeObserver(tell);
    watcher.observe(el);
    return () => watcher.disconnect();
  }, [kind]);

  // Время записи у ядра: паузы уже вычтены
  useEffect(() => {
    if (kind !== 'timer' || !live.current) return;
    const read = () =>
      invoke<{ active_duration: number | null; is_paused: boolean }>('get_recording_state')
        .then((s) => setClock({ seconds: s.active_duration ?? 0, paused: s.is_paused }))
        .catch(() => undefined);
    void read();
    const timer = setInterval(read, 1000);
    return () => clearInterval(timer);
  }, [kind]);

  if (!view) return null;

  const close = (label: string) => (
    <button type="button" aria-label={label} title={label} className={cn(CLOSE_BUTTON, 'shade-notice-close size-9')} onClick={() => answer('close')}>
      <CloseGlyph />
    </button>
  );

  return (
    <div className="shade-call-pill">
      <div ref={box} key={view.kind} className="shade-call-in w-max select-none">
        {view.kind === 'timer' ? (
          <div className="flex items-center gap-1 p-1">
            <button
              type="button"
              className="flex h-9 items-center gap-2.5 rounded-full pl-3.5 pr-2 text-[15px] font-medium tabular-nums"
              aria-label={`${t('callOpenShade')}, ${formatTimer(clock.seconds)}`}
              title={t('callOpenShade')}
              onClick={() => answer('open')}
            >
              <span className={cn('size-2.5 rounded-full', clock.paused ? 'bg-foreground/40' : 'bg-record')} aria-hidden />
              {formatTimer(clock.seconds)}
            </button>
            {close(t('callHide'))}
          </div>
        ) : (
          <div className="flex items-center gap-3 p-3.5" role="group" aria-label={title(view)}>
            {view.kind === 'failed' ? (
              <NoticeMark tone="error">
                <NoticeGlyph kind="problem" />
              </NoticeMark>
            ) : view.kind === 'starting' ? (
              <NoticeMark>
                <NoticeGlyph kind="progress" />
              </NoticeMark>
            ) : (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={BRAND_MARK_SRC} alt="" width={36} height={36} className="size-9 shrink-0" draggable={false} />
            )}
            <div className="min-w-0 pr-3">
              <p className={NOTICE_TITLE}>{title(view)}</p>
              {view.kind !== 'starting' && <p className={cn('mt-0.5 tabular-nums', NOTICE_HINT)}>{hint(view)}</p>}
            </div>
            {view.kind === 'offer' && (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  aria-label={t('callMore')}
                  aria-haspopup="menu"
                  title={t('callMore')}
                  className={cn(CLOSE_BUTTON, 'shade-notice-close size-9')}
                  onClick={(e) => {
                    const r = e.currentTarget.getBoundingClientRect();
                    send('call_menu', { label: muteLabel(view.app), x: r.left, y: r.bottom + 6 });
                  }}
                >
                  <DotsThreeIcon className="size-5" />
                </button>
                <Button className={cn(NOTICE_ACTION, 'px-4 text-[13px]')} onClick={() => answer('record')}>
                  {t('callRecord')}
                </Button>
                {close(t('close'))}
              </div>
            )}
            {view.kind === 'ending' && (
              <Button variant="secondary" className={NOTICE_SECONDARY} onClick={() => answer('keep')}>
                {t('callKeep')}
              </Button>
            )}
            {view.kind === 'failed' && (
              <div className="flex items-center gap-2">
                <Button variant="secondary" className={NOTICE_SECONDARY} onClick={() => answer('open')}>
                  {t('callOpenShade')}
                </Button>
                {close(t('close'))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
