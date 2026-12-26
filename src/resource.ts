import type { MaybePromise } from "./maybe-promise.ts";

/** Something that an app needs while it serves, such as a database. */
export interface Resource {
  /** Runs before the app takes requests. If it fails, the app doesn't start. */
  start?(): MaybePromise<unknown>;
  /** Runs once all requests are answered. */
  stop?(): MaybePromise<unknown>;
}
