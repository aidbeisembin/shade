// Пустая главная: пока встреч нет ни в списке, ни в корзине, фильтровать и искать нечего.
// Чипы «Все 0», «С итогами 0», «Корзина 0» и лупа не показываются, остаётся одна фраза над
// кнопкой записи (docs/ui/meetings-list.md, «Пока встреч нет»).

export interface HomeState {
  /** Список прочитан. Пока читается или не прочитался, про пустоту ничего не известно. */
  ready: boolean;
  meetings: number;
  /** В корзине: вернуть встречу можно только через её чип, поэтому с ней чипы остаются. */
  trashed: number;
}

export function nothingYet({ ready, meetings, trashed }: HomeState): boolean {
  return ready && meetings === 0 && trashed === 0;
}

/**
 * Какой фильтр действует. Чипов нет: всегда «Все», иначе человек, удаливший насовсем последнюю
 * встречу из «Корзины», остался бы в пустой корзине без способа выйти.
 */
export function activeFilter<F extends string>(chosen: F, all: F, state: HomeState): F {
  return nothingYet(state) ? all : chosen;
}

/** Фраза под заголовком: идущая запись уже началась, звать нажать кнопку нельзя, её на экране нет. */
export function emptyHint(recording: boolean): 'noMeetingsRecording' | 'noMeetingsHint' {
  return recording ? 'noMeetingsRecording' : 'noMeetingsHint';
}
