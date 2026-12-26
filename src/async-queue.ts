/** Values that arrive on their own, for a loop with `for await` to take. It is for one loop. */
export class AsyncQueue<T> implements AsyncIterableIterator<T> {
  readonly #values: T[] = [];
  readonly #limit: number;
  readonly #onEnd: () => void;
  #waiting: ((result: IteratorResult<T>) => void) | undefined;
  #hasEnded = false;

  /** `onEnd` runs once, as soon as the loop or the queue ends. A queue with more than `limit` values ends. */
  constructor(limit: number, onEnd: () => void = () => {}) {
    this.#limit = limit;
    this.#onEnd = onEnd;
  }

  push(value: T): void {
    if (this.#hasEnded) return;
    if (this.#waiting) {
      this.#waiting({ value, done: false });
      this.#waiting = undefined;
    } else if (this.#values.length < this.#limit) {
      this.#values.push(value);
    } else {
      this.end();
    }
  }

  /** Ends the loop, once it has taken the values that are left. */
  end(): void {
    if (this.#hasEnded) return;
    this.#hasEnded = true;
    this.#waiting?.({ value: undefined, done: true });
    this.#onEnd();
  }

  async next(): Promise<IteratorResult<T>> {
    if (this.#values.length > 0) return { value: this.#values.shift()!, done: false };
    if (this.#hasEnded) return { value: undefined, done: true };
    return new Promise((resolve) => {
      this.#waiting = resolve;
    });
  }

  async return(): Promise<IteratorResult<T>> {
    this.#values.length = 0;
    this.end();
    return { value: undefined, done: true };
  }

  [Symbol.asyncIterator](): this {
    return this;
  }
}
