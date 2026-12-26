import type { Middleware } from "../middleware.ts";

/**
 * Lets requests take this long instead of the app's `requestSeconds`, such as for a report. 0 allows any time.
 * When the time is up the client gets a 503, and `c.signal` aborts.
 */
export function timeout(seconds: number): Middleware {
  if (!(seconds >= 0)) throw new RangeError(`the seconds have to be 0 or more, not ${seconds}`);
  return (c, next) => {
    c["~timeLimit"].change(seconds * 1000);
    return next();
  };
}
