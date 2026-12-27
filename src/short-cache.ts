/** More would mostly be entries that nobody asks for again. */
const MAX_ENTRIES = 10_000;

interface Entry<T> {
  readonly value: T;
  readonly until: number;
}

/**
 * Keeps what was found for a short time, such as who a cookie belongs to. Those who ask for the same thing at once
 * share one search.
 */
export class ShortCache<T> {
  readonly #ms: number;
  readonly #entries = new Map<string, Entry<T>>();
  readonly #searches = new Map<string, Promise<T | undefined>>();

  constructor(seconds: number) {
    if (!(seconds >= 0)) throw new RangeError(`cacheSeconds has to be 0 or more, not ${seconds}`);
    this.#ms = seconds * 1000;
  }

  /** Whether it keeps anything at all. */
  get isOn(): boolean {
    return this.#ms > 0;
  }

  /** Gives what is kept, or searches for it. That nothing was found isn't kept. */
  async get(key: string, search: () => Promise<T | undefined>): Promise<T | undefined> {
    const entry = this.#entries.get(key);
    if (entry && entry.until > performance.now()) return entry.value;
    let searching = this.#searches.get(key);
    if (!searching) {
      searching = this.#search(key, search);
      this.#searches.set(key, searching);
    }
    return searching;
  }

  /** Forgets one entry. */
  delete(key: string): void {
    this.#entries.delete(key);
    this.#searches.delete(key);
  }

  /** Forgets the entries for which this is so. */
  deleteWhere(isGone: (value: T) => boolean): void {
    for (const [key, { value }] of this.#entries) if (isGone(value)) this.#entries.delete(key);
    // Nobody knows yet what these will find, and it may be from before the change.
    this.#searches.clear();
  }

  clear(): void {
    this.#entries.clear();
    this.#searches.clear();
  }

  async #search(key: string, search: () => Promise<T | undefined>): Promise<T | undefined> {
    // This has the search start after it is noted.
    await undefined;
    const searching = this.#searches.get(key);
    const until = performance.now() + this.#ms;
    try {
      const value = await search();
      // If it was forgotten in the meantime, this may be what was there before.
      if (value !== undefined && searching && this.#searches.get(key) === searching) {
        this.#entries.delete(key);
        this.#entries.set(key, { value, until });
        if (this.#entries.size > MAX_ENTRIES) this.#entries.delete(this.#entries.keys().next().value!);
      }
      return value;
    } finally {
      if (this.#searches.get(key) === searching) this.#searches.delete(key);
    }
  }
}
