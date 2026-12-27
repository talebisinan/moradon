/** A call that took longer than its `timeoutMs`. The app may still act on it. */
export class CallTimeoutError extends Error {
  override readonly name = "CallTimeoutError";

  constructor(readonly timeoutMs: number) {
    super(`no answer within ${timeoutMs} ms`);
  }
}

/** A time by which a call has to be done, and its place in the list of all of them. */
export class Deadline {
  previous: Deadline = this;
  next: Deadline = this;

  constructor(
    public at: number,
    readonly expire: () => void,
  ) {}
}

/**
 * Runs what expires. All deadlines share one timer, which stays once they are met, since a timer for each call
 * would take longer. They are in a linked list, as a `Set` halved the throughput over shared memory.
 */
class Deadlines {
  /** Where the list starts and ends. */
  readonly #ends = new Deadline(Number.POSITIVE_INFINITY, () => {});
  #timer: ReturnType<typeof setTimeout> | undefined;
  #timerAt = Number.POSITIVE_INFINITY;

  /** Adds a deadline that is in no list yet, or no longer in one. */
  add(deadline: Deadline): void {
    const last = this.#ends.previous;
    deadline.previous = last;
    deadline.next = this.#ends;
    last.next = deadline;
    this.#ends.previous = deadline;
    if (deadline.at < this.#timerAt) this.#schedule(deadline.at);
  }

  /** Takes a deadline out, which does nothing if it already is. */
  remove(deadline: Deadline): void {
    deadline.previous.next = deadline.next;
    deadline.next.previous = deadline.previous;
    deadline.previous = deadline;
    deadline.next = deadline;
  }

  #schedule(at: number): void {
    clearTimeout(this.#timer);
    this.#timerAt = at;
    this.#timer = setTimeout(() => this.#sweep(), Math.max(0, at - performance.now()));
    // What a call waits for keeps the process running, not this. Browsers give a number here.
    if (typeof this.#timer === "object") this.#timer.unref();
  }

  #sweep(): void {
    this.#timerAt = Number.POSITIVE_INFINITY;
    const now = performance.now();
    let next = Number.POSITIVE_INFINITY;
    let deadline = this.#ends.next;
    while (deadline !== this.#ends) {
      const following = deadline.next;
      if (deadline.at > now) {
        next = Math.min(next, deadline.at);
      } else {
        this.remove(deadline);
        deadline.expire();
      }
      deadline = following;
    }
    if (next < this.#timerAt) this.#schedule(next);
  }
}

export const deadlines = new Deadlines();

/** Gives what the promise does, or fails with a `CallTimeoutError` if that takes too long. 0 waits forever. */
export function withTimeout<T>(promise: Promise<T>, timeoutMs: number, onTimeout?: () => void): Promise<T> {
  if (timeoutMs === 0) return promise;
  return new Promise((resolve, reject) => {
    const deadline = new Deadline(performance.now() + timeoutMs, () => {
      reject(new CallTimeoutError(timeoutMs));
      onTimeout?.();
    });
    deadlines.add(deadline);
    promise.then(
      (value) => {
        deadlines.remove(deadline);
        resolve(value);
      },
      (error) => {
        deadlines.remove(deadline);
        reject(error);
      },
    );
  });
}
