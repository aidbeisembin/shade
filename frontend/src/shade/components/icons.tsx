// Одна толщина линий у всех значков Shade (docs/ui/foundations.md, «Иконки»): ICON_LINE = 24 из 256,
// как у Phosphor bold (шевроны, лупа): 1,875 px при 20 px, 1,5 px при 16 px.
//  - Галочка, крестик и «i» свои, линией этой толщины: у Phosphor залитые Check и X нарисованы
//    квадратом, а CheckFat (61/256) и прежние XFatIcon, InfoFatIcon (44/256) были в 2-2,5 раза толще.
//  - Залитые знаки Phosphor с тонкими линиями 16/256 (стрелки, часы, ножка микрофона, лучи солнца,
//    волны звука, ползунки) берутся отсюда: обводка 8/256 по контуру доводит линии до 24, залитые
//    части прибавляют по 4/256 с каждой стороны (0,3 px при 20 px), на глаз не меняются.
//  - Waveform в заливке нарисован на плашке (запрещено), здесь он bold: те же столбики толщиной 24.
// Цвет currentColor, размер 1em, задаёт класс, как у остальных значков Shade.
'use client';

import { forwardRef, type ReactNode, type SVGProps } from 'react';
import {
  ArrowClockwise as PhArrowClockwise,
  ArrowCounterClockwise as PhArrowCounterClockwise,
  ArrowDown as PhArrowDown,
  ArrowUpRight as PhArrowUpRight,
  ClockCounterClockwise as PhClockCounterClockwise,
  Microphone as PhMicrophone,
  MicrophoneSlash as PhMicrophoneSlash,
  SlidersHorizontal as PhSlidersHorizontal,
  SpeakerHigh as PhSpeakerHigh,
  Sun as PhSun,
  UserSound as PhUserSound,
  Waveform as PhWaveform,
  type Icon,
  type IconProps,
} from '@phosphor-icons/react';

/** Толщина линии значка в единицах сетки 256 (Phosphor bold). */
export const ICON_LINE = 24;

type LineProps = SVGProps<SVGSVGElement> & {
  /** Толщина линии в единицах сетки 256; по умолчанию ICON_LINE. Тоньше только для оптической
   *  компенсации рядом с текстом, с причиной в комментарии на месте. */
  line?: number;
};

function lineSvg(children: ReactNode, { line = ICON_LINE, ...props }: LineProps) {
  return (
    <svg
      width="1em"
      height="1em"
      viewBox="0 0 256 256"
      fill="none"
      stroke="currentColor"
      strokeWidth={line}
      strokeLinecap="round"
      strokeLinejoin="round"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      {...props}
    >
      {children}
    </svg>
  );
}

/** Минус: слабая сторона в списке плюсов и минусов. Линией ICON_LINE. */
export function MinusIcon(props: LineProps) {
  return lineSvg(<path d="M48 128h160" />, props);
}

/** Галочка «готово». Рисунок Phosphor Check, линией ICON_LINE. */
export function CheckIcon(props: LineProps) {
  return lineSvg(<polyline points="40 144 96 200 224 72" />, props);
}

/** Крестик «закрыть», «отменить». Рисунок Phosphor X, линией ICON_LINE. */
export function XIcon(props: LineProps) {
  return lineSvg(<path d="M56 56 200 200M200 56 56 200" />, props);
}

/** Знак «сведения» без круга (круг даёт карточка). Перекладина ICON_LINE, точка чуть крупнее линии, как у Phosphor. */
export function InfoIcon(props: LineProps) {
  return lineSvg(
    <>
      <circle cx="128" cy="76" r="16" fill="currentColor" stroke="none" />
      <path d="M128 124v84" />
    </>,
    props,
  );
}

/** Обновление: стрелка вниз, «есть что скачать». Рисунок Phosphor ArrowDown, линией. */
export function UpdateIcon(props: LineProps) {
  return lineSvg(<path d="M128 40v176M56 144l72 72 72-72" />, props);
}

/** Проблема: треугольник с восклицательным знаком, линией. */
export function WarningIcon(props: LineProps) {
  return lineSvg(
    <>
      <path d="M142.4 40.2l87.5 151.9c6.3 11-1.7 24.7-14.4 24.7H40.5c-12.7 0-20.7-13.7-14.4-24.7l87.5-151.9c6.3-11 22.5-11 28.8 0ZM128 144v-40" />
      <circle cx="128" cy="180" r="12" fill="currentColor" stroke="none" />
    </>,
    props,
  );
}

/** Восстановлено: часы со стрелкой назад, линией. */
export function RecoveryIcon(props: LineProps) {
  return lineSvg(<path d="M128 80v48l40 24M72 104H32V64M67.6 192a88 88 0 1 0-1.8-126.2L32 104" />, props);
}

/** Три точки «Ещё». У Phosphor залитая DotsThree нарисована на плашке (запрещено), здесь только точки:
 *  диаметр 40/256 (3,1 px при 20 px), промежуток 32/256. */
export function DotsThreeIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg width="1em" height="1em" viewBox="0 0 256 256" fill="currentColor" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" {...props}>
      <circle cx="56" cy="128" r="20" />
      <circle cx="128" cy="128" r="20" />
      <circle cx="200" cy="128" r="20" />
    </svg>
  );
}

// Обводка поверх заливки: линии 16/256 становятся ICON_LINE
const THICKEN = { stroke: 'currentColor', strokeWidth: ICON_LINE - 16, strokeLinejoin: 'round' } as const;

function thickened(Base: Icon, name: string): Icon {
  const C = forwardRef<SVGSVGElement, IconProps>((props, ref) => <Base ref={ref} {...THICKEN} {...props} weight="fill" />);
  C.displayName = name;
  return C as Icon;
}

export const ArrowClockwise = thickened(PhArrowClockwise, 'ArrowClockwise');
export const ArrowCounterClockwise = thickened(PhArrowCounterClockwise, 'ArrowCounterClockwise');
export const ArrowDown = thickened(PhArrowDown, 'ArrowDown');
export const ArrowUpRight = thickened(PhArrowUpRight, 'ArrowUpRight');
export const ClockCounterClockwise = thickened(PhClockCounterClockwise, 'ClockCounterClockwise');
export const Microphone = thickened(PhMicrophone, 'Microphone');
export const MicrophoneSlash = thickened(PhMicrophoneSlash, 'MicrophoneSlash');
export const SlidersHorizontal = thickened(PhSlidersHorizontal, 'SlidersHorizontal');
export const SpeakerHigh = thickened(PhSpeakerHigh, 'SpeakerHigh');
export const Sun = thickened(PhSun, 'Sun');
export const UserSound = thickened(PhUserSound, 'UserSound');

const WaveformBold = forwardRef<SVGSVGElement, IconProps>((props, ref) => <PhWaveform ref={ref} {...props} weight="bold" />);
WaveformBold.displayName = 'Waveform';
export const Waveform = WaveformBold as Icon;

/** Знак на кнопке записи: пять полос звука (контур от владельца 2026-11-20), цвет от кнопки. */
export function RecordGlyph({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" strokeWidth={0.5} strokeLinejoin="round" aria-hidden className={className}>
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M12 3.25C12.4142 3.25 12.75 3.58579 12.75 4V20C12.75 20.4142 12.4142 20.75 12 20.75C11.5858 20.75 11.25 20.4142 11.25 20V4C11.25 3.58579 11.5858 3.25 12 3.25ZM8 6.25C8.41421 6.25 8.75 6.58579 8.75 7V17C8.75 17.4142 8.41421 17.75 8 17.75C7.58579 17.75 7.25 17.4142 7.25 17V7C7.25 6.58579 7.58579 6.25 8 6.25ZM16 6.25C16.4142 6.25 16.75 6.58579 16.75 7V17C16.75 17.4142 16.4142 17.75 16 17.75C15.5858 17.75 15.25 17.4142 15.25 17V7C15.25 6.58579 15.5858 6.25 16 6.25ZM4 10.25C4.41421 10.25 4.75 10.5858 4.75 11V13C4.75 13.4142 4.41421 13.75 4 13.75C3.58579 13.75 3.25 13.4142 3.25 13V11C3.25 10.5858 3.58579 10.25 4 10.25ZM20 10.25C20.4142 10.25 20.75 10.5858 20.75 11V13C20.75 13.4142 20.4142 13.75 20 13.75C19.5858 13.75 19.25 13.4142 19.25 13V11C19.25 10.5858 19.5858 10.25 20 10.25Z"
      />
    </svg>
  );
}

/** Имена, которые в слое Shade берутся только отсюда (страж lib/icons-guard.test.ts). */
export const LINE_FIXED = [
  'Check',
  'CheckFat',
  'X',
  'ArrowClockwise',
  'ArrowCounterClockwise',
  'ArrowDown',
  'ArrowUpRight',
  'ClockCounterClockwise',
  'Microphone',
  'MicrophoneSlash',
  'SlidersHorizontal',
  'SpeakerHigh',
  'Sun',
  'UserSound',
  'Waveform',
  'DotsThree',
] as const;
