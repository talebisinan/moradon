import type { Bus } from "./bus.ts";

/** An app while it is served. Code that runs for it can tell by this which one it is. */
export interface Home {
  /** Carries the messages of the app's channels, except for those with a bus of their own. */
  readonly bus: Bus | undefined;
  /** By `tick`. */
  readonly startedAt: number;
}

/** Nearly always there is only one. */
const served: Home[] = [];
let ticks = 0;

/** Counts on, to tell what came first. */
export const tick = () => ++ticks;

export function openHome(bus: Bus | undefined): Home {
  const home = { bus, startedAt: tick() };
  served.push(home);
  return home;
}

export function closeHome(home: Home): void {
  const index = served.indexOf(home);
  if (index >= 0) served.splice(index, 1);
}

export const isServed = (home: Home | undefined): home is Home => home !== undefined && served.includes(home);

export const firstHome = (): Home | undefined => served[0];
