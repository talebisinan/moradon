/** Says when it is time to clean up again. Whoever asks does it in passing, so this needs no timer. */
export class CleanUpSchedule {
  readonly #everyMs: number;
  #nextAt: number;

  /** By default it is due at once, and with `waitsFirst` only once the interval is over. */
  constructor(everyMs: number, { waitsFirst = false } = {}) {
    this.#everyMs = everyMs;
    this.#nextAt = waitsFirst ? Date.now() + everyMs : 0;
  }

  /** Whether it is time now. If so, the next time is an interval later. */
  takeIfDue(now = Date.now()): boolean {
    if (now < this.#nextAt) return false;
    this.#nextAt = now + this.#everyMs;
    return true;
  }
}
