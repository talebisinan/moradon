import type { Bus } from "./bus.ts";
import type { MaybePromise } from "./maybe-promise.ts";

/** Something that an app needs while it serves, such as a database. */
export interface Resource {
  /** What this needs itself, such as the database of jobs. `app.with` adds that too, before this. */
  readonly uses?: readonly Resource[];
  /** Carries the messages of all channels that have no bus of their own, while the app is served. */
  readonly channelBus?: Bus;
  /** Runs before the app takes requests. If it fails, the app doesn't start. */
  start?(): MaybePromise<unknown>;
  /** Runs once all requests are answered. */
  stop?(): MaybePromise<unknown>;
}
