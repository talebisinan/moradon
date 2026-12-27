import type { Context } from "./context.ts";
import type { MaybePromise } from "./maybe-promise.ts";
import type { Reply } from "./reply.ts";

/** Runs the middleware that comes next, or the handler, and gives the reply. An error is a reply by then. */
export type Next = () => MaybePromise<Reply>;

/**
 * Runs around handlers. It answers with what it returns, or with the reply of `next` if it returns nothing.
 *
 * `Adds` are the variables that it sets with `c.set`. The handlers after it know their types.
 */
export type Middleware<Adds = {}> = (
  c: Context<Adds>,
  next: Next,
  // biome-ignore lint/suspicious/noConfusingVoidType: a function without a return gives void
) => MaybePromise<Reply | void>;

/**
 * What `provide`, `before` and `after` make: middleware that says apart which variables it reads and which it adds.
 * So `app.use` can tell its function what earlier middleware has set.
 */
export interface Step<Reads = {}, Adds = {}> {
  (c: Context<Reads>, next: Next): MaybePromise<Reply>;
  /** It has no value. */
  readonly "~adds": Adds;
}
