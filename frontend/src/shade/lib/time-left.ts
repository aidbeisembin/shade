// Сколько осталось распознаванию: по скорости уже пройденных процентов.
//
// Крышку закрыли - Mac спит и просыпается на несколько секунд раз в четверть часа. Такие паузы в
// скорость не идут, иначе после открытия «осталось» показывало бы часы (владелец 29.12.2026).

/** Дольше этого между двумя событиями хода: Mac спал, а не считал. */
export const SLEEP_GAP_MS = 90_000;
/** Распознавание в ядре занимает проценты с 25 до 80 (retranscription.rs), до и после - секунды. */
const FROM = 25;
const TO = 80;
/** Раньше этого скорость ещё не ясна. */
const MIN_STEPS = 3;

export class TimeLeft {
  private at: number | null = null;
  private start: number | null = null;
  private worked = 0;

  constructor(private now: () => number = () => Date.now()) {}

  /** Новый процент; ответ: минут осталось (не меньше 1) или `null`, пока не ясно. */
  push(percent: number): number | null {
    const now = this.now();
    if (percent < FROM || percent >= TO) return null;
    if (this.start === null) this.start = percent;
    else if (this.at !== null && now - this.at <= SLEEP_GAP_MS) this.worked += now - this.at;
    this.at = now;
    const done = percent - this.start;
    if (done < MIN_STEPS || this.worked === 0) return null;
    return Math.max(1, Math.round(((this.worked / done) * (TO - percent)) / 60_000));
  }
}
