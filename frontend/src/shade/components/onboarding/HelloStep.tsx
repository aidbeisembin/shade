// Шаг 1: обложка с живым показом работы, под ней логотип, одна строка и «Начать».
// Показ (6 с, один раз, .shade-ob-demo-* в globals.css): сразу стоит итоговый кадр, капсула и итоги
// Indigo; через 0,9 с он сменяется кнопкой записи, она нажимается и превращается в капсулу с
// таймером, над ней по очереди появляются три реплики, их сменяют итоги, и кадр остаётся.
// Знак на кнопке тот же, что на кнопке записи в приложении: её человек и увидит на главной.
// Реплики, капсула и итоги собраны в одну группу по оптическому центру обложки (около 65 %
// её высоты), без пустой середины. Загрузка моделей стартует уже на этом шаге (ShadeOnboarding).
// Полоски в капсуле украшение, а не уровень звука: его ядро во время записи не отдаёт.
'use client';

import { useEffect, useState, type CSSProperties } from 'react';
import { Sparkle, Stop } from '@phosphor-icons/react';
import { Button } from '@/shade/components/ui/button';
import { Spinner } from '@/shade/components/ui/spinner';
import { t, type StringKey } from '@/shade/strings';
import { TITLE_CLASS, mainButtonClass } from './ui';
import { useLang } from '@/shade/lib/lang';
import { RecordGlyph } from '@/shade/components/icons';

const LOGO_SRC = '/brand/shade.svg';
/**
 * Таймер капсулы: когда какая секунда на нём, мс от начала показа. До первого шага стоит
 * итоговый кадр с 00:04, капсула появляется снова на 2 с (.shade-ob-demo-cap в globals.css).
 */
const TIMER_STEPS: ReadonlyArray<readonly [ms: number, sec: number]> = [[1200, 0], [2950, 1], [3950, 2], [4950, 3], [5950, 4]];

// Вымышленный разговор для показа (имя, реплика): тексты в словаре
const LINES: [StringKey, StringKey][] = [
  ['obLineAnna', 'obLineAnnaFirst'],
  ['obLineOleg', 'obLineOlegText'],
  ['obLineAnna', 'obLineAnnaSecond'],
];

export function HelloStep({ ready, busy, onStart }: { ready: boolean; busy: boolean; onStart: () => void }) {
  useLang();
  return (
    <div className="flex flex-col">
      <DemoRecording />
      <div className="mt-8 flex items-center gap-4">
        {/* eslint-disable-next-line @next/next/no-img-element -- статическая выгрузка без оптимизатора изображений */}
        <img src={LOGO_SRC} width={48} height={48} alt={t('appName')} draggable={false} className="shade-ob-logo size-12 shrink-0" />
        <h1 className={`shade-ob-rise ${TITLE_CLASS} [--d:120ms]`}>{t('obHelloLine')}</h1>
      </div>
      <Button size="main" className={mainButtonClass(busy, 'shade-ob-rise mt-8 [--d:200ms]')} aria-busy={busy} disabled={!ready || busy} onClick={onStart}>
        {(busy || !ready) && <Spinner size={20} tone="inherit" />}
        {busy ? t('obOpening') : t('obStart')}
      </Button>
    </div>
  );
}

function SpeechBars({ count, className }: { count: number; className?: string }) {
  return (
    <span aria-hidden className={`flex items-center gap-1 ${className ?? ''}`}>
      {Array.from({ length: count }, (_, i) => (
        <span key={i} className="shade-ob-bar-wave h-full w-1 rounded-full bg-current" style={{ '--i': i } as CSSProperties} />
      ))}
    </span>
  );
}

/** Секунды на таймере капсулы; без движения стоит итоговый кадр. */
function useDemoSeconds() {
  const [sec, setSec] = useState(4);
  useEffect(() => {
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    const timers = TIMER_STEPS.map(([ms, s]) => window.setTimeout(() => setSec(s), ms));
    return () => timers.forEach((id) => window.clearTimeout(id));
  }, []);
  return sec;
}

/** Обложка с показом: высота пропорциональна ширине (8:3, как у обложки доступа), отступ как у плитки (20 px), группа по оптическому центру. */
function DemoRecording() {
  useLang();
  const sec = useDemoSeconds();
  return (
    <div aria-hidden className="flex aspect-[8/3] items-center justify-center rounded-nested bg-muted p-5">
      <div className="-mt-1.5 flex w-[72%] flex-col items-center gap-3">
        {/* Реплики, затем на их месте итоги */}
        <div className="relative h-[96px] w-full">
          <div className="flex flex-col gap-2">
            {LINES.map(([who, text], i) => (
              <p key={text} className={`shade-ob-demo-l${i + 1} truncate text-[15px] leading-6`}>
                <span className="font-semibold">{t(who)}.</span> <span className="text-muted-foreground">{t(text)}</span>
              </p>
            ))}
          </div>
          <div className="shade-ob-demo-sum shade-role shade-role-indigo-soft absolute inset-0 flex flex-col justify-center rounded-[12px] px-4 py-2">
            <p className="flex items-center gap-2 text-[15px] font-bold leading-6">
              <Sparkle className="size-5" />
              {t('obDemoSummary')}
            </p>
            <p className="mt-1 text-balance text-[15px] font-medium leading-6">{t('obDemoSummaryText')}</p>
          </div>
        </div>
        {/* Кнопка записи и капсула на одном месте */}
        <div className="relative flex h-12 w-full items-center justify-center">
          <div className="shade-ob-demo-cap flex h-12 items-center gap-3 rounded-full bg-card pl-4 pr-2 shadow-sm">
            <span className="size-2.5 rounded-full bg-record" />
            <span className="w-12 text-[17px] font-bold tabular-nums">00:0{sec}</span>
            <SpeechBars count={6} className="h-5 text-foreground/45" />
            <span className="ml-1 flex size-8 items-center justify-center rounded-full bg-record text-record-foreground">
              <Stop className="size-4" />
            </span>
          </div>
          <span className="shade-ob-demo-rec absolute flex size-12 items-center justify-center rounded-full bg-primary text-on-role">
            <RecordGlyph className="size-6" />
          </span>
        </div>
      </div>
    </div>
  );
}
