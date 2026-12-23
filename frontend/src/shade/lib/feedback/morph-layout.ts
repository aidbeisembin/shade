// Куда раскрывается форма «Написать отзыв» (components/feedback/FeedbackMorph.tsx).
// Обычно правым краем по кнопке. В узком окне кнопка стоит под подписью у левого края плитки:
// от правого края форма уезжала за плитку, поэтому её место прижимается к полям плитки.

export interface MorphPlace {
  /** Ширина раскрытой формы, px. */
  width: number;
  /** Левый край формы относительно левого края кнопки, px (отрицательный: левее кнопки). */
  x: number;
}

/**
 * anchor: края кнопки; bounds: края плитки без полей; want: ширина формы, когда места хватает.
 * Места меньше: форма сужается до него. Замер не удался (нулевая плитка): ширина want, правым
 * краем по кнопке, как раньше.
 */
export function morphPlace(anchor: { left: number; right: number }, bounds: { left: number; right: number }, want: number): MorphPlace {
  const free = bounds.right - bounds.left;
  if (!(free > 0)) return { width: want, x: anchor.right - anchor.left - want };
  const width = Math.min(want, free);
  const left = Math.min(Math.max(anchor.right - width, bounds.left), bounds.right - width);
  return { width, x: left - anchor.left };
}
