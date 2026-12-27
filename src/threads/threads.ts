import { signalFor } from "../current.ts";
import { HttpError } from "../errors.ts";
import type { Resource } from "../resource.ts";
import type { Outcome, Task } from "./protocol.ts";

export interface ThreadsOptions {
  /** How many calls run at once in each process, 2 by default. Each needs a processor of its own. */
  readonly threads?: number;
  /** How many calls may wait for a thread, 1000 by default. More are refused with a 503. */
  readonly maxWaiting?: number;
}

export interface RunOptions {
  /**
   * Gives up when it aborts too, and ends the thread if it is at it already. The signal of the request or the job
   * that calls counts anyway, unless this is `null`.
   */
  readonly signal?: AbortSignal | null;
}

type FunctionsOf<M> = {
  [K in keyof M as M[K] extends (...args: any[]) => unknown ? K : never]: M[K] extends (
    ...args: infer Args
  ) => infer Result
    ? { readonly args: Args; readonly result: Awaited<Result> }
    : never;
};

interface Call {
  readonly task: Task;
  readonly signal: AbortSignal | undefined;
  readonly onAbort: () => void;
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: unknown) => void;
}

/** What Bun's have besides those of browsers. */
type BunWorker = Worker & { ref(): void; unref(): void };

interface Thread {
  readonly worker: BunWorker;
  call: Call | undefined;
}

/**
 * Runs the functions of a module in other threads, for work that keeps the processor busy for a millisecond or
 * more, such as resizing an image. The process answers other requests in the meantime:
 * `await images.run("resize", [bytes, 200])`. A call ends with the request or the job that made it.
 *
 * What only waits, such as for a database or another server, needs none of this. Arguments and results are copied,
 * and the module has its own variables in each thread. Threads start with the first calls.
 */
export class Threads<M> implements Resource {
  readonly #module: string;
  readonly #size: number;
  readonly #maxWaiting: number;
  readonly #threads = new Set<Thread>();
  readonly #idle: Thread[] = [];
  /** In the order in which they came. */
  readonly #waiting = new Set<Call>();
  #lastId = 0;
  #isStopped = false;

  constructor(module: URL, { threads = 2, maxWaiting = 1000 }: ThreadsOptions = {}) {
    if (!Number.isInteger(threads) || threads < 1) {
      throw new RangeError(`threads has to be a whole number from 1, not ${threads}`);
    }
    this.#module = module.href;
    this.#size = threads;
    this.#maxWaiting = maxWaiting;
  }

  /** Calls a function that the module exports, and gives what it returns. */
  run<K extends keyof FunctionsOf<M> & string>(
    name: K,
    args: FunctionsOf<M>[K]["args"],
    options: RunOptions = {},
  ): Promise<FunctionsOf<M>[K]["result"]> {
    const signal = signalFor(options.signal);
    return new Promise<any>((resolve, reject) => {
      if (this.#isStopped) throw new Error("the threads are stopped");
      signal?.throwIfAborted();
      const isFull = this.#idle.length === 0 && this.#threads.size >= this.#size;
      if (isFull && this.#waiting.size >= this.#maxWaiting) {
        throw new HttpError(503, "the server is busy", { headers: { "retry-after": "1" } });
      }
      const task = { id: ++this.#lastId, module: this.#module, name, args: args as readonly unknown[] };
      const call: Call = { task, signal, onAbort: () => this.#abandon(call), resolve, reject };
      signal?.addEventListener("abort", call.onAbort, { once: true });
      this.#waiting.add(call);
      this.#next();
    });
  }

  /** Ends all threads. Calls that are under way fail. */
  stop(): void {
    this.#isStopped = true;
    const error = new Error("the threads are stopped");
    for (const call of this.#waiting) settle(call).reject(error);
    this.#waiting.clear();
    for (const thread of [...this.#threads]) this.#end(thread, error);
  }

  [Symbol.dispose](): void {
    this.stop();
  }

  /** Has free threads take the calls that wait. */
  #next(): void {
    for (const call of this.#waiting) {
      const thread = this.#idle.pop() ?? (this.#threads.size < this.#size ? this.#start() : undefined);
      if (!thread) return;
      this.#waiting.delete(call);
      try {
        thread.worker.postMessage(call.task);
      } catch (error) {
        // An argument that can't be copied, such as a function.
        this.#idle.push(thread);
        settle(call).reject(error);
        continue;
      }
      thread.call = call;
      // Only a thread that is at work keeps the process running.
      thread.worker.ref();
    }
  }

  #start(): Thread {
    const worker = new Worker(new URL("./program.ts", import.meta.url).href) as BunWorker;
    const thread: Thread = { worker, call: undefined };
    this.#threads.add(thread);
    worker.addEventListener("message", ({ data }: MessageEvent<Outcome>) => this.#finish(thread, data));
    worker.addEventListener("error", ({ message }) =>
      this.#end(thread, new Error(`a thread failed: ${message}`)),
    );
    worker.addEventListener("close", () => this.#end(thread, new Error("a thread ended before it was done")));
    return thread;
  }

  #finish(thread: Thread, outcome: Outcome): void {
    const { call } = thread;
    if (!call || !this.#threads.has(thread)) return;
    thread.call = undefined;
    thread.worker.unref();
    this.#idle.push(thread);
    const { resolve, reject } = settle(call);
    if ("httpError" in outcome) {
      const { status, message, headers } = outcome.httpError;
      reject(new HttpError(status, message, { headers }));
    } else if ("error" in outcome) reject(outcome.error);
    else resolve(outcome.value);
    this.#next();
  }

  /** Takes a thread out, and another one starts when there is something to do. */
  #end(thread: Thread, error: unknown): void {
    if (!this.#threads.delete(thread)) return;
    const index = this.#idle.indexOf(thread);
    if (index >= 0) this.#idle.splice(index, 1);
    thread.worker.terminate();
    if (thread.call) settle(thread.call).reject(error);
    thread.call = undefined;
    if (!this.#isStopped) this.#next();
  }

  /** Nobody waits for this call any more. Code that runs can only be stopped with its thread. */
  #abandon(call: Call): void {
    const { reason } = call.signal!;
    if (this.#waiting.delete(call)) call.reject(reason);
    else for (const thread of this.#threads) if (thread.call === call) this.#end(thread, reason);
  }
}

/** Once a call is over, its signal has nothing to say any more. */
function settle(call: Call): Call {
  call.signal?.removeEventListener("abort", call.onAbort);
  return call;
}
