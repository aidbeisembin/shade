// Полосы уровня звука в капсуле записи: высоты без React и без CSS-перехода.
//
// Раньше высоты сглаживал `transition: transform`. Каждый шаг (10 раз в секунду) WebKit заводил
// по новой анимации на полосу, 90 объектов в секунду, и в фоне не успевал их убирать: страница
// набирала около 25 МБ за минуту записи. Теперь плавность считается здесь, а рисует её само
// событие ядра recording-level (~30 раз в секунду).

/** Новая полоса справа раз в столько мс. */
export const STEP_MS = 100;
/** За столько мс полоса доезжает до новой высоты (как было у CSS: линейно). */
export const EASE_MS = 120;

export interface LevelBarsModel {
  /** Событие ядра: сила голоса 0..1 (voiceAmount). */
  push(voice: number, now: number): void;
  /** Высоты на момент now, 0..1, слева направо. */
  heights(now: number): number[];
  /** Высоты, к которым полосы едут. */
  targets(): readonly number[];
}

export function createLevelBars(count: number, startedAt: number, easeMs = EASE_MS): LevelBarsModel {
  let from: number[] = Array(count).fill(0);
  let to: number[] = Array(count).fill(0);
  let stepAt = startedAt;
  let peak = 0;

  const heights = (now: number) => {
    const k = easeMs > 0 ? Math.min(1, Math.max(0, (now - stepAt) / easeMs)) : 1;
    return to.map((target, i) => from[i] + (target - from[i]) * k);
  };

  return {
    heights,
    targets: () => to,
    push(voice, now) {
      peak = Math.max(peak, voice);
      if (now - stepAt < STEP_MS) return;
      from = heights(now);
      to = [...to.slice(1), peak];
      stepAt = now;
      peak = 0;
    },
  };
}
