import { AsyncLocalStorage } from "node:async_hooks";
import type { Home } from "./home.ts";

/** What can be called off, such as a request or a job. Its signal may only be made once someone asks. */
interface Work {
  readonly signal: AbortSignal;
}

interface Current {
  /** What each message in the log has. */
  readonly details: Readonly<Record<string, unknown>>;
  work: Work | undefined;
  home: Home | undefined;
  /** Whether it was made for a request that is yet to come, which then fills it in. */
  isOpen: boolean;
}

/** What the code that runs belongs to. There is one for all parts, since each takes time for every request. */
const current = new AsyncLocalStorage<Current>();

const NO_DETAILS = {};

export const currentDetails = () => current.getStore()?.details;

/** The app that the code runs for. */
export const currentHome = () => current.getStore()?.home;

/** Runs a function for an app, outside of its requests. */
export function withHome<T>(home: Home | undefined, task: () => T): T {
  const details = current.getStore()?.details ?? NO_DETAILS;
  return home ? current.run({ details, work: undefined, home, isOpen: false }, task) : task();
}

/** Runs a function in which messages have these details too. `isOpen` says that the task is to answer a request. */
export function withDetails<T>(details: Current["details"], task: () => T, isOpen = false): T {
  const around = current.getStore();
  const all = { ...around?.details, ...details };
  return current.run({ details: all, work: around?.work, home: around?.home, isOpen }, task);
}

/** Runs `task(a, b)` as a part of some work, for the given app or the one that this runs for already. */
export function withWork<A, B, T>(
  work: Work,
  home: Home | undefined,
  task: (a: A, b: B) => T,
  a: A,
  b: B,
): T {
  const around = current.getStore();
  if (around?.isOpen) {
    around.isOpen = false;
    around.work = work;
    around.home = home;
    return task(a, b);
  }
  const details = around?.details ?? NO_DETAILS;
  return current.run({ details, work, home: home ?? around?.home, isOpen: false }, task, a, b);
}

/** Runs a function that belongs to no request or job, though one may have caused it. */
export function withoutWork(task: () => void): void {
  const around = current.getStore();
  if (around?.work) current.run({ ...around, work: undefined, isOpen: false }, task);
  else task();
}

/**
 * The signal for something that a request or a job waits for: that of the work itself, and the given one too. With
 * `null`, nothing calls it off.
 */
export function signalFor(given: AbortSignal | null | undefined): AbortSignal | undefined {
  if (given === null) return undefined;
  const own = current.getStore()?.work?.signal;
  return own && given && own !== given ? AbortSignal.any([own, given]) : (given ?? own);
}
