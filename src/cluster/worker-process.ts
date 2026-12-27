import type { Subprocess } from "bun";
import { packedApp } from "../packed.ts";
import type { FrameSocket } from "./frames.ts";
import { type FromWorker, HUB_VARIABLE, type ToWorker, WORKER_VARIABLE } from "./protocol.ts";

/** An executable knows by the variables that it is a worker, and has no other program in it. */
const commandOf = () =>
  packedApp()
    ? [process.execPath]
    : [process.execPath, ...process.execArgv, new URL("./worker.ts", import.meta.url).pathname];

const MAX_START_MS = 60_000;

/** How many pings in a row a worker may leave unanswered. */
const MAX_UNANSWERED = 3;

/** How much longer than a worker's own limit the supervisor waits for it to end. */
export const EXTRA_STOP_MS = 2_000;

/** One of the processes that serve an app, seen from its supervisor. */
export class WorkerProcess {
  readonly id: number;
  /** Resolves once it takes requests, and rejects if it ends before that. */
  readonly ready: Promise<void>;
  /** Says how it ended. */
  readonly ended: Promise<string>;
  readonly startedAt = performance.now();
  readonly #process: Subprocess;
  readonly #resolveReady: () => void;
  #socket: FrameSocket<ToWorker, FromWorker> | undefined;
  #isReady = false;
  #unanswered = 0;
  #killedFor: string | undefined;
  readonly #syncs = new Map<number, () => void>();
  #lastSync = 0;

  constructor(id: number, hubPath: string, sharedMemory: number | undefined) {
    this.id = id;
    this.#process = Bun.spawn(commandOf(), {
      env: { ...process.env, [HUB_VARIABLE]: hubPath, [WORKER_VARIABLE]: String(id) },
      stdio: ["ignore", "inherit", "inherit", ...(sharedMemory === undefined ? [] : [sharedMemory])],
    });
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    this.ready = promise;
    this.#resolveReady = resolve;
    const timer = setTimeout(() => this.kill("didn't start in time"), MAX_START_MS);
    this.ended = this.#process.exited.then(() => {
      clearTimeout(timer);
      const { signalCode, exitCode } = this.#process;
      const how = this.#killedFor ?? (signalCode ? `was ended by ${signalCode}` : `ended with ${exitCode}`);
      for (const resolve of this.#syncs.values()) resolve();
      reject(new Error(`process ${this.pid} ${how} before it served the app`));
      return how;
    });
    this.ready.then(
      () => clearTimeout(timer),
      () => {},
    );
  }

  get pid(): number {
    return this.#process.pid;
  }

  get isReady(): boolean {
    return this.#isReady;
  }

  /** What it can be reached by, once it has connected. */
  get socket(): FrameSocket<ToWorker, FromWorker> | undefined {
    return this.#socket;
  }

  connected(socket: FrameSocket<ToWorker, FromWorker>): void {
    this.#socket = socket;
  }

  serves(): void {
    this.#isReady = true;
    this.#resolveReady();
  }

  answered(): void {
    this.#unanswered = 0;
  }

  /**
   * Asks for a sign of life, and kills it if there were none for a while. This counts pings rather than time,
   * so that nobody is killed because the whole machine was asleep.
   */
  ping(): void {
    if (!this.#isReady) return;
    if (this.#unanswered >= MAX_UNANSWERED) {
      this.kill("was hung");
      return;
    }
    this.#unanswered++;
    this.#socket?.control({ type: "ping" });
  }

  /** Resolves once it has handled all that was sent to it before, or has ended. */
  sync(): Promise<void> {
    if (!this.#isReady || !this.#socket) return Promise.resolve();
    const id = ++this.#lastSync;
    this.#socket.control({ type: "sync", id });
    return new Promise((resolve) => this.#syncs.set(id, resolve));
  }

  synced(id: number): void {
    this.#syncs.get(id)?.();
    this.#syncs.delete(id);
  }

  /** Has it finish what is under way, and resolves once it has ended. */
  async stop(isReplaced: boolean, maxMs: number): Promise<void> {
    // Without a connection it can't have clients yet.
    if (!this.#socket || !this.#isReady) this.kill("wasn't needed any more");
    else this.#socket.control({ type: "stop", isReplaced });
    const timer = setTimeout(() => this.kill("didn't stop in time"), maxMs + EXTRA_STOP_MS);
    await this.ended;
    clearTimeout(timer);
  }

  kill(reason: string): void {
    this.#killedFor ??= reason;
    this.#process.kill("SIGKILL");
  }
}
