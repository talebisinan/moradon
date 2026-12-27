import { mkdtempSync, rmSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";
import { log } from "../log.ts";
import { MemoryRateLimits } from "../rate-limit-store.ts";
import { loadSharedMemory } from "../serving/load-shared-memory.ts";
import type { RunningCluster, Served } from "../serving/serve.ts";
import { DEFAULT_STOP_SECONDS, type ServeSettings } from "../serving/settings.ts";
import { type FrameHandler, listenFrames } from "./frames.ts";
import { GuardProcess } from "./guard-process.ts";
import type { FromWorker, ToWorker } from "./protocol.ts";
import { EXTRA_STOP_MS, WorkerProcess } from "./worker-process.ts";

export interface ClusterOptions {
  /** How many processes serve the app. By default as many as there are processors. */
  readonly processes?: number;
  /** How long a process may be too busy to give a sign of life before it is replaced. 30 by default. */
  readonly hangSeconds?: number;
}

const DEFAULT_HANG_SECONDS = 30;

/** Pings go unanswered 3 times before a process counts as hung, and the next one finds that out. */
const PINGS_PER_HANG = 4;

const FIRST_RETRY_MS = 100;
const LAST_RETRY_MS = 10_000;

/** A process that lived for this long didn't fail because of how it started. */
const HEALTHY_MS = 10_000;

/** How many processes in a row may fail to start, before the supervisor gives up. */
const MAX_FAILED_STARTS = 8;

/** How long a worker waits at most for the others to handle what it published. One of them may hang. */
const MAX_SETTLE_MS = 1_000;

/** The place of one worker, whichever process has it. */
interface Slot {
  worker: WorkerProcess;
  /** What is being done to the place, so that a restart and a reload don't mix. */
  task: Promise<unknown>;
}

/**
 * Keeps processes that serve an app running, and carries messages between them. It runs none of the app's code,
 * so a mistake there can't take it down.
 */
export class Supervisor implements RunningCluster, Served {
  readonly url: URL;
  readonly closed: Promise<void>;
  readonly "~ended": Promise<void>;
  readonly #module: string;
  readonly #settings: ServeSettings;
  readonly #stopMs: number;
  readonly #folder: string;
  readonly #guard: GuardProcess;
  readonly #hub: { stop(force?: boolean): void };
  readonly #sharedMemory: SharedListener | undefined;
  readonly #limits = new MemoryRateLimits();
  readonly #pings: Timer;
  /** All processes that haven't ended, also those that are on their way in or out. */
  readonly #workers = new Map<number, WorkerProcess>();
  readonly #slots: Slot[] = [];
  readonly #settleClosed: { resolve: () => void; reject: (error: unknown) => void };
  #lastId = 0;
  #reloading: Promise<void> = Promise.resolve();
  #stopping: Promise<void> | undefined;

  private constructor(
    module: URL,
    settings: ServeSettings,
    hangSeconds: number,
    url: URL,
    sharedMemory: SharedListener | undefined,
  ) {
    this.url = url;
    this.#module = module.href;
    this.#settings = settings;
    this.#stopMs = (settings.stopSeconds ?? DEFAULT_STOP_SECONDS) * 1000;
    this.#sharedMemory = sharedMemory;
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    this["~ended"] = promise.catch(() => {});
    // A promise of its own, so that a failure that nobody handles ends this process.
    this.closed = promise.then();
    this.#settleClosed = { resolve, reject };
    // Only this user can open the folder.
    this.#folder = mkdtempSync(join(tmpdir(), "moradon-"));
    this.#guard = new GuardProcess({ folder: this.#folder, stopMs: this.#stopMs + EXTRA_STOP_MS });
    this.#hub = listenFrames<ToWorker, FromWorker>(this.#hubPath, (getSocket) => this.#accept(getSocket));
    this.#pings = setInterval(
      () => {
        for (const worker of this.#workers.values()) worker.ping();
      },
      (hangSeconds * 1000) / PINGS_PER_HANG,
    );
  }

  static async start(module: URL, options: ServeSettings & ClusterOptions): Promise<Supervisor> {
    const { processes = availableParallelism(), hangSeconds = DEFAULT_HANG_SECONDS, ...settings } = options;
    if (!Number.isInteger(processes) || processes < 1) {
      throw new RangeError(`processes has to be a whole number from 1, not ${processes}`);
    }
    if (!(hangSeconds > 0)) throw new RangeError(`hangSeconds has to be more than 0, not ${hangSeconds}`);
    const url = await findPort(settings);
    const sharedMemory =
      settings.shm === undefined ? undefined : (await loadSharedMemory()).listenForWorkers(settings.shm);
    const port = Number(url.port) || (settings.tls ? 443 : 80);
    const supervisor = new Supervisor(module, { ...settings, port }, hangSeconds, url, sharedMemory);
    try {
      // If the app can't start, one error says so better than one from each process.
      await supervisor.#addSlot();
      await Promise.all(Array.from({ length: processes - 1 }, () => supervisor.#addSlot()));
    } catch (error) {
      await supervisor.stop();
      throw error;
    }
    return supervisor;
  }

  get processes(): readonly number[] {
    return this.#slots.map(({ worker }) => worker.pid);
  }

  reload(): Promise<void> {
    const reloaded = this.#reloading.then(async () => {
      for (const slot of this.#slots) await this.#runFor(slot, () => this.#reloadSlot(slot));
    });
    this.#reloading = reloaded.catch(() => {});
    return reloaded;
  }

  stop(): Promise<void> {
    this.#stopping ??= this.#stop();
    return this.#stopping;
  }

  [Symbol.asyncDispose](): Promise<void> {
    return this.stop();
  }

  get #hubPath(): string {
    return join(this.#folder, "hub.sock");
  }

  async #stop(failure?: unknown): Promise<void> {
    clearInterval(this.#pings);
    await Promise.all([...this.#workers.values()].map((worker) => worker.stop(false, this.#stopMs)));
    this.#guard.stop();
    this.#hub.stop(true);
    this.#sharedMemory?.close();
    rmSync(this.#folder, { recursive: true, force: true });
    if (failure === undefined) this.#settleClosed.resolve();
    else this.#settleClosed.reject(failure);
  }

  #spawn(): WorkerProcess {
    if (this.#stopping) throw new Error("the supervisor is stopping");
    const worker = new WorkerProcess(++this.#lastId, this.#hubPath, this.#sharedMemory?.fd);
    this.#workers.set(worker.id, worker);
    this.#tellGuard();
    void worker.ended.then(() => {
      this.#workers.delete(worker.id);
      this.#tellGuard();
    });
    return worker;
  }

  #tellGuard(): void {
    this.#guard.watch([...this.#workers.values()].map(({ pid }) => pid));
  }

  async #addSlot(): Promise<void> {
    const worker = this.#spawn();
    await worker.ready;
    const slot = { worker, task: Promise.resolve() };
    this.#slots.push(slot);
    void this.#watch(slot);
  }

  /** Does one thing after the other to a slot. */
  #runFor(slot: Slot, task: () => Promise<void>): Promise<void> {
    const result = slot.task.then(task);
    slot.task = result.catch(() => {});
    return result;
  }

  /** Replaces the slot's worker whenever it ends without having been told to. */
  async #watch(slot: Slot): Promise<void> {
    let quickEnds = 0;
    while (!this.#stopping) {
      const { worker } = slot;
      const how = await worker.ended;
      await this.#runFor(slot, async () => {
        if (this.#stopping || slot.worker !== worker) return;
        quickEnds = performance.now() - worker.startedAt < HEALTHY_MS ? quickEnds + 1 : 0;
        log.error(`process ${worker.pid} ${how}, so another one replaces it`);
        await this.#replace(slot, quickEnds);
      });
    }
  }

  async #replace(slot: Slot, quickEnds: number): Promise<void> {
    for (let failedStarts = 0; ; failedStarts++) {
      const retries = Math.max(quickEnds - 1, 0) + failedStarts;
      if (retries > 0) await Bun.sleep(Math.min(FIRST_RETRY_MS * 2 ** (retries - 1), LAST_RETRY_MS));
      if (this.#stopping) return;
      const worker = this.#spawn();
      try {
        await worker.ready;
        slot.worker = worker;
        return;
      } catch (error) {
        if (this.#stopping) return;
        log.error("a process didn't start", { error });
        if (failedStarts + 1 < MAX_FAILED_STARTS) continue;
        // Whatever runs this process can do more than it can, if it learns of the failure.
        this.#stopping = this.#stop(new Error("the app's processes don't start any more", { cause: error }));
        return;
      }
    }
  }

  async #reloadSlot(slot: Slot): Promise<void> {
    const worker = this.#spawn();
    await worker.ready;
    const old = slot.worker;
    slot.worker = worker;
    await old.stop(true, this.#stopMs);
  }

  /** Takes the connection of a worker, and does what it asks for. */
  #accept(getSocket: () => NonNullable<WorkerProcess["socket"]>): FrameHandler<FromWorker> {
    let worker: WorkerProcess | undefined;
    const others = () => [...this.#workers.values()].filter((other) => other !== worker);
    return {
      control: (message) => {
        switch (message.type) {
          case "hello": {
            worker = this.#workers.get(message.worker);
            worker?.connected(getSocket());
            getSocket().control({
              type: "start",
              app: this.#module,
              settings: this.#settings,
              team: { pagesFolder: join(this.#folder, "pages") },
            });
            break;
          }
          case "ready":
            worker?.serves();
            break;
          case "pong":
            worker?.answered();
            break;
          case "synced":
            worker?.synced(message.id);
            break;
          case "settle": {
            const answer = () => getSocket().control({ type: "settled", id: message.id });
            const all = Promise.all(others().map((other) => other.sync()));
            void Promise.race([all, Bun.sleep(MAX_SETTLE_MS)]).then(answer);
            break;
          }
          case "hit": {
            const { id, name, key, windowMs } = message;
            getSocket().control({ type: "hits", id, ...this.#limits.hit(name, key, windowMs) });
          }
        }
      },
      broadcast: (bytes) => {
        // The socket uses that memory again before the others have taken it.
        const copy = Buffer.from(bytes);
        for (const { socket } of others()) socket?.broadcast(copy);
      },
      missed: () => {
        for (const { socket } of others()) socket?.control({ type: "~missed" });
      },
      closed: () => {},
    };
  }
}

/** A socket that all workers accept clients of shared memory from. */
export interface SharedListener {
  readonly fd: number;
  close(): void;
}

/** Checks that nobody else has the port, which processes that share it couldn't tell, and picks one for 0. */
async function findPort({ port, hostname, tls }: ServeSettings): Promise<URL> {
  const probe = Bun.serve({
    ...(port !== undefined && { port }),
    ...(hostname !== undefined && { hostname }),
    ...(tls && { tls }),
    fetch: () => new Response(null, { status: 503 }),
  });
  const { url } = probe;
  await probe.stop(true);
  return url;
}
