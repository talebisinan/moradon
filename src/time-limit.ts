import type { RequestSource } from "./request.ts";
import { type Deadline, deadlines } from "./timeout.ts";

/** How long one request may take. Middleware can change that while it is answered. */
export class TimeLimit {
  readonly #source: RequestSource;
  readonly #start = performance.now();
  #milliseconds: number | undefined;
  #deadline: Deadline | undefined;
  #expire: (() => void) | undefined;
  #controller: AbortController | undefined;
  #signal: AbortSignal | undefined;
  #isOver = false;

  constructor(source: RequestSource) {
    this.#source = source;
  }

  /** Aborts when the time is up, or the client has gone. */
  get signal(): AbortSignal {
    if (!this.#signal) {
      this.#controller = new AbortController();
      if (this.#isOver) this.#abort();
      const { signal } = this.#source;
      this.#signal = signal ? AbortSignal.any([signal, this.#controller.signal]) : this.#controller.signal;
    }
    return this.#signal;
  }

  /** Allows this much time from the start of the request on. 0 allows any. */
  change(milliseconds: number): void {
    this.#milliseconds = milliseconds;
    this.#source.allowTime?.(milliseconds);
    if (this.#expire) this.#schedule();
  }

  /** Gives the reply, or another one if the time is up first. */
  guard<T>(reply: Promise<T>, defaultMs: number, onExpired: () => T): Promise<T> {
    this.#milliseconds ??= defaultMs;
    return new Promise((resolve, reject) => {
      this.#expire = () => {
        this.#isOver = true;
        this.#abort();
        resolve(onExpired());
      };
      this.#schedule();
      reply.then(resolve, reject).finally(() => {
        this.#expire = undefined;
        if (this.#deadline) deadlines.remove(this.#deadline);
      });
    });
  }

  #schedule(): void {
    if (this.#deadline) deadlines.remove(this.#deadline);
    this.#deadline = undefined;
    if (!this.#milliseconds) return;
    this.#deadline = deadlines.add(this.#start + this.#milliseconds, () => this.#expire?.());
  }

  #abort(): void {
    this.#controller?.abort(new DOMException("the request took too long", "TimeoutError"));
  }
}
