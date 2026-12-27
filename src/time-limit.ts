import type { MaybePromise } from "./maybe-promise.ts";
import type { RequestSource } from "./request.ts";
import { Deadline, deadlines } from "./timeout.ts";

/** What becomes of a reply that may come too late. */
export interface Outcome<T, U> {
  /** Makes the result of the reply that comes first. */
  finish(reply: T): U;
  onError(error: unknown): MaybePromise<T>;
  onExpired(): T;
}

/**
 * How long one request may take. Middleware can change that while it is answered. It is its own place in the list
 * of deadlines, since each object more takes time for every request.
 */
export class TimeLimit extends Deadline {
  readonly #source: RequestSource;
  readonly #start: number;
  #milliseconds: number | undefined;
  #outcome: Outcome<any, unknown> | undefined;
  #resolve: ((result: unknown) => void) | undefined;
  #reject: ((error: unknown) => void) | undefined;
  #isGuarding = false;
  #controller: AbortController | undefined;
  #signal: AbortSignal | undefined;
  #isOver = false;

  constructor(source: RequestSource) {
    const start = performance.now();
    super(start, expire);
    this.#start = start;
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
    if (!this.#isGuarding) return;
    deadlines.remove(this);
    this.#schedule();
  }

  /**
   * Gives what `finish` makes of the reply, or of another one if the time is up first. Errors are turned into
   * replies here too, since each step with a promise of its own would slow down every request.
   */
  guard<T, U>(reply: Promise<T>, defaultMs: number, outcome: Outcome<T, U>): Promise<U> {
    this.#milliseconds ??= defaultMs;
    this.#outcome = outcome;
    this.#isGuarding = true;
    const result = new Promise<U>((resolve, reject) => {
      this.#resolve = resolve as (result: unknown) => void;
      this.#reject = reject;
    });
    this.#schedule();
    // Not `finally`, which would take two more promises for each request.
    reply.then(
      (value) => this.#end(value),
      (error) => this.#recover(error),
    );
    return result;
  }

  /** @internal */
  "~expire"(): void {
    this.#isOver = true;
    this.#abort();
    this.#settle(this.#outcome!.onExpired());
  }

  #end(reply: unknown): void {
    this.#stop();
    if (!this.#isOver) this.#settle(reply);
  }

  /** Asks for a reply to the error, even if the time is up, so that the app hears of it. */
  #recover(error: unknown): void {
    const fail = (another: unknown) => {
      this.#stop();
      this.#reject!(another);
    };
    try {
      const reply = this.#outcome!.onError(error);
      if (reply instanceof Promise) reply.then((value) => this.#end(value), fail);
      else this.#end(reply);
    } catch (another) {
      fail(another);
    }
  }

  #settle(reply: unknown): void {
    try {
      this.#resolve!(this.#outcome!.finish(reply));
    } catch (error) {
      this.#reject!(error);
    }
  }

  #stop(): void {
    this.#isGuarding = false;
    deadlines.remove(this);
  }

  #schedule(): void {
    if (!this.#milliseconds) return;
    this.at = this.#start + this.#milliseconds;
    deadlines.add(this);
  }

  #abort(): void {
    this.#controller?.abort(new DOMException("the request took too long", "TimeoutError"));
  }
}

function expire(this: Deadline): void {
  (this as TimeLimit)["~expire"]();
}
