import type { Bus } from "../bus.ts";
import { Channel } from "../channel.ts";
import { CleanUpSchedule } from "../clean-up-schedule.ts";
import { withWork } from "../current.ts";
import type { Database } from "../database/database.ts";
import { log, withLogDetails } from "../log.ts";
import type { MaybePromise } from "../maybe-promise.ts";
import type { Resource } from "../resource.ts";
import { GiveUpError } from "./give-up-error.ts";
import { type ClaimedJob, type FailedJob, JobStore } from "./job-store.ts";
import { checkSchedule, nextTime, type Schedule } from "./schedule.ts";

const SECOND_MS = 1_000;

/** How often to look for jobs of other processes, and for those whose time has come. */
const POLL_MS = SECOND_MS;

/** How often to tell other processes of new jobs at most. Those that hear of it look until there are none left. */
const TELL_MS = 20;

/** After how long without a sign of life a process counts as dead, and another does its jobs. */
const CLAIM_MS = 30 * SECOND_MS;
const EXTEND_MS = CLAIM_MS / 3;

/** How long jobs that are under way may take once the app stops, and then how long to stop by themselves. */
const STOP_MS = 5 * SECOND_MS;
const ABORT_MS = SECOND_MS;

const FIRST_RETRY_MS = 10 * SECOND_MS;
const LAST_RETRY_MS = 6 * 3600 * SECOND_MS;

const KEEP_FAILED_MS = 30 * 24 * 3600 * SECOND_MS;
const CLEAN_UP_MS = 3600 * SECOND_MS;

const DEFAULT_CONCURRENCY = 10;
const DEFAULT_ATTEMPTS = 8;
const DEFAULT_TIMEOUT_SECONDS = 300;

export interface JobsOptions {
  /** Where to keep the jobs, in the tables `moradon_jobs` and `moradon_schedules`. */
  readonly database: Database;
  /** How many jobs each process does at once, 10 by default. With 0 it only adds jobs, for others to do. */
  readonly concurrency?: number;
  /**
   * Tells programs that weren't started by the same `serve` of new jobs when this one is busy, such as those on
   * other machines. By default that is the one of `app.with(bus)`. Without any, they look once a second.
   */
  readonly bus?: Bus;
}

export interface JobOptions {
  /** How often to try, 8 times by default. That takes about 3 hours, since each wait is longer than the last. */
  readonly attempts?: number;
  /** How long one try may take, 5 minutes by default. */
  readonly timeoutSeconds?: number;
}

export interface AddOptions {
  /** How long to wait before the job runs. */
  readonly delaySeconds?: number;
  /** While there is a job with the same key, waiting or running, this adds nothing. */
  readonly key?: string;
}

/** What a job knows of itself. */
export interface JobRun {
  /** The same for each try, so it can tell another service that a request is a repetition. */
  readonly id: string;
  /** 1 for the first time. */
  readonly attempt: number;
  /**
   * Aborts when the time is up or the app stops. Moradon's `fetch` and `Threads` go by it already, so pass it on
   * only to what else may take long.
   */
  readonly signal: AbortSignal;
}

/** A kind of job, which can be added any number of times. */
export interface Job<T> {
  readonly name: string;
  /**
   * Keeps a job, for this or another process to do it soon. In a transaction of the same database, the job is
   * only there if the transaction is. It tells whether the job was added, which only a `key` can prevent.
   */
  add(input: T, options?: AddOptions): Promise<boolean>;
}

interface Definition {
  readonly run: (input: any, run: JobRun) => MaybePromise<unknown>;
  readonly attempts: number;
  readonly timeoutMs: number;
}

/** A job that this process does now. */
interface Running {
  readonly job: ClaimedJob;
  readonly claim: string;
  readonly abort: AbortController;
  done: Promise<void>;
}

/** Why a job ends early, as the reason of its signal. */
class StoppedError extends Error {
  override readonly name = "StoppedError";
}
/** Another process does the job by now, so what comes of it here doesn't count. */
class LostError extends Error {
  override readonly name = "LostError";
}

/**
 * Does things later, or again and again, in any of the processes that serve the app: `app.with(jobs)`. A job is
 * tried again if it fails, and also if its process dies. So it may run twice, and has to be fine with that.
 */
export class Jobs implements Resource {
  readonly uses: readonly Resource[];
  readonly #database: Database;
  readonly #store: JobStore;
  readonly #concurrency: number;
  readonly #definitions = new Map<string, Definition>();
  readonly #schedules = new Map<string, Schedule>();
  readonly #running = new Map<string, Running>();
  #loop: Promise<void> | undefined;
  #isStopping = false;
  /** Ends the pause of the loop. */
  #wake = () => {};
  #isAwake = false;
  #extendAt = 0;
  /** When to look at the schedules again. */
  #schedulesAt = 0;
  /** Says that there are jobs which their own process has no time for. */
  readonly #news: Channel<null>;
  #tellAt = 0;
  #unsubscribe = () => {};
  readonly #cleanUps = new CleanUpSchedule(CLEAN_UP_MS);

  constructor({ database, concurrency = DEFAULT_CONCURRENCY, bus }: JobsOptions) {
    this.#news = new Channel("moradon/jobs", bus ? { bus } : {});
    this.uses = [database];
    this.#database = database;
    this.#store = new JobStore(database);
    this.#concurrency = concurrency;
  }

  /**
   * Says how to do a kind of job. Its input is kept as JSON. Jobs that were added before a new version of the app
   * are done by the new one, so keep the name, and be ready for old inputs.
   */
  define<T = void>(
    name: string,
    run: (input: T, run: JobRun) => MaybePromise<unknown>,
    options: JobOptions = {},
  ): Job<T> {
    const { attempts = DEFAULT_ATTEMPTS, timeoutSeconds = DEFAULT_TIMEOUT_SECONDS } = options;
    if (this.#definitions.has(name)) throw new TypeError(`there already is a job "${name}"`);
    if (!(attempts >= 1)) throw new TypeError("a job needs at least 1 attempt");
    this.#definitions.set(name, { run, attempts, timeoutMs: timeoutSeconds * SECOND_MS });
    return { name, add: (input, options) => this.#add(name, input, options) };
  }

  /**
   * Does something again and again, once for all processes. If the app didn't run when it was time, it does so
   * once when it starts. While one is still under way, the next is left out.
   */
  every(
    name: string,
    schedule: Schedule,
    run: (run: JobRun) => MaybePromise<unknown>,
    options?: JobOptions,
  ): void {
    checkSchedule(schedule);
    this.define(name, (_: undefined, details) => run(details), options);
    this.#schedules.set(name, schedule);
  }

  /** The jobs that were tried as often as they may be, the last first. They are kept for 30 days. */
  failed(limit = 100): Promise<FailedJob[]> {
    return this.#store.failed(limit);
  }

  /** Has a job that failed start over. It tells whether there was one. */
  async retry(id: string): Promise<boolean> {
    const isThere = await this.#store.retryFailed(id);
    this.#database.afterCommit(() => this.#wakeUp());
    return isThere;
  }

  /**
   * Does all jobs that are due, and those that they add, and then returns. This is for tests, where nothing else
   * runs them. Jobs that fail wait for their next try as always.
   */
  async runDue(): Promise<void> {
    if (this.#loop) throw new Error("the jobs run by themselves already");
    await this.#prepare();
    for (;;) {
      await this.#tick();
      if (this.#running.size === 0) return;
      await Promise.all([...this.#running.values()].map(({ done }) => done));
    }
  }

  async start(): Promise<void> {
    if (this.#concurrency === 0 || this.#definitions.size === 0) return;
    await this.#prepare();
    if (this.#loop) return;
    this.#unsubscribe = this.#news.subscribe("added", () => {
      if (this.#free > 0) this.#wakeUp();
    });
    this.#loop = this.#run();
  }

  /** Lets jobs that are under way finish for a few seconds. Others start those over that don't. */
  async stop(): Promise<void> {
    this.#isStopping = true;
    this.#unsubscribe();
    this.#wakeUp();
    const all = () => Promise.all([...this.#running.values()].map(({ done }) => done));
    if (this.#running.size > 0) await Promise.race([all(), Bun.sleep(STOP_MS)]);
    for (const { abort } of this.#running.values()) abort.abort(new StoppedError("the app is stopping"));
    if (this.#running.size > 0) await Promise.race([all(), Bun.sleep(ABORT_MS)]);
    await this.#loop;
    this.#loop = undefined;
  }

  async #add(name: string, input: unknown, { delaySeconds = 0, key }: AddOptions = {}): Promise<boolean> {
    const runAt = Date.now() + delaySeconds * SECOND_MS;
    const wasAdded = await this.#store.add({ name, input, runAt, key });
    if (wasAdded && delaySeconds <= 0) this.#database.afterCommit(() => this.#announce());
    return wasAdded;
  }

  /** Has this process look for a new job, or others if it has no time. */
  #announce(): void {
    if (this.#loop && this.#free > 0) {
      this.#wakeUp();
      return;
    }
    const now = performance.now();
    if (now < this.#tellAt) return;
    this.#tellAt = now + TELL_MS;
    this.#news.publish("added", null);
  }

  /** How many more jobs may start. */
  get #free(): number {
    // With a `concurrency` of 0 nothing starts by itself, but `runDue` still does the jobs, as many at once as
    // by default.
    return (this.#concurrency || DEFAULT_CONCURRENCY) - this.#running.size;
  }

  async #prepare(): Promise<void> {
    this.#schedulesAt = 0;
    for (const [name, schedule] of this.#schedules) {
      await this.#store.setSchedule(name, JSON.stringify(schedule), nextTime(schedule, Date.now()));
    }
  }

  async #run(): Promise<void> {
    while (!this.#isStopping || this.#running.size > 0) {
      try {
        await this.#tick();
      } catch (error) {
        // Such as while the database starts again. The jobs are still there after.
        log.error("jobs can't be looked for", { error });
        await Bun.sleep(POLL_MS);
      }
      await this.#pause();
    }
  }

  /** Does everything that it is time for, without waiting for the jobs. */
  async #tick(): Promise<void> {
    const now = Date.now();
    if (now >= this.#extendAt && this.#running.size > 0) await this.#extend(now);
    if (this.#isStopping) return;
    if (this.#cleanUps.takeIfDue(now)) {
      await this.#store.deleteFailedBefore(now - KEEP_FAILED_MS);
    }
    // This also runs after each job, which is more often than schedules need.
    if (now >= this.#schedulesAt) {
      await this.#store.addScheduled([...this.#schedules.keys()], (name, now) =>
        nextTime(this.#schedules.get(name)!, now),
      );
      this.#schedulesAt = now + POLL_MS;
    }
    const free = this.#free;
    if (free <= 0) return;
    const claim = crypto.randomUUID();
    const names = [...this.#definitions.keys()];
    if (names.length === 0) return;
    if (this.#running.size === 0) this.#extendAt = now + EXTEND_MS;
    const jobs = await this.#store.claim(names, free, claim, Date.now() + CLAIM_MS);
    for (const job of jobs) {
      if (this.#isStopping) await this.#store.release(job.id, claim);
      else this.#start(job, claim);
    }
  }

  #start(job: ClaimedJob, claim: string): void {
    const running: Running = { job, claim, abort: new AbortController(), done: Promise.resolve() };
    this.#running.set(job.id, running);
    running.done = withLogDetails({ job: job.name, jobId: job.id }, () => this.#do(running))
      // Then it comes back once the claim is over.
      .catch((error) => log.error("what came of a job wasn't written down", { error }))
      .finally(() => {
        this.#running.delete(job.id);
        this.#wakeUp();
      });
  }

  async #do({ job, claim, abort }: Running): Promise<void> {
    const { id, attempt, input } = job;
    const { run, attempts, timeoutMs } = this.#definitions.get(job.name)!;
    if (attempt > attempts) {
      log.error("a job failed for good, since its process ended each time");
      return this.#store.fail(id, claim, "its process ended each time");
    }
    const { signal } = abort;
    const timer = setTimeout(() => abort.abort(new Error("the job took too long")), timeoutMs);
    const start = performance.now();
    try {
      const aborted = new Promise<never>((_, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
      await Promise.race([
        withWork(abort, undefined, async (input, about) => run(input, about), input, { id, attempt, signal }),
        aborted,
      ]);
    } catch (error) {
      return await this.#handleFailure(job, claim, signal.aborted ? signal.reason : error, attempts);
    } finally {
      clearTimeout(timer);
    }
    await this.#store.complete(id, claim);
    log.info("a job is done", { ms: Math.round(performance.now() - start) });
  }

  async #handleFailure(
    { id, attempt }: ClaimedJob,
    claim: string,
    error: unknown,
    attempts: number,
  ): Promise<void> {
    if (error instanceof LostError)
      return log.warn("another process does a job that this one was too slow for");
    if (error instanceof StoppedError) return this.#store.release(id, claim);
    const message = error instanceof Error ? error.message : String(error);
    if (attempt >= attempts || error instanceof GiveUpError) {
      log.error("a job failed for good", { attempt, error });
      return this.#store.fail(id, claim, message);
    }
    const delayMs = retryDelay(attempt);
    log.warn("a job failed, and is tried again", {
      attempt,
      inSeconds: Math.round(delayMs / SECOND_MS),
      error,
    });
    return this.#store.retryAt(id, claim, Date.now() + delayMs, message);
  }

  /** Tells the others that the jobs here are still under way. */
  async #extend(now: number): Promise<void> {
    this.#extendAt = now + EXTEND_MS;
    const byClaim = Map.groupBy(this.#running.values(), ({ claim }) => claim);
    for (const [claim, running] of byClaim) {
      const kept = await this.#store.extend(
        running.map(({ job }) => job.id),
        claim,
        now + CLAIM_MS,
      );
      for (const { job, abort } of running) {
        // One that has just ended isn't there any more either.
        if (!kept.has(job.id) && this.#running.has(job.id))
          abort.abort(new LostError("another process has it"));
      }
    }
  }

  #wakeUp(): void {
    this.#isAwake = true;
    this.#wake();
  }

  async #pause(): Promise<void> {
    if (!this.#isAwake) {
      await new Promise<void>((resolve) => {
        const untilSchedules = this.#schedules.size > 0 ? this.#schedulesAt - Date.now() : POLL_MS;
        const timer = setTimeout(resolve, Math.min(POLL_MS, Math.max(1, untilSchedules)));
        this.#wake = () => {
          clearTimeout(timer);
          resolve();
        };
      });
    }
    this.#isAwake = false;
  }
}

/** Waits three times as long after each try, give or take, so that not all come back at once. */
function retryDelay(attempt: number): number {
  const delay = Math.min(FIRST_RETRY_MS * 3 ** (attempt - 1), LAST_RETRY_MS);
  return delay * (0.8 + Math.random() * 0.4);
}
