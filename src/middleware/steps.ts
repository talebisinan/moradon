/** Middleware for when all that it does comes before or after the handler. */
import type { Context } from "../context.ts";
import { type MaybePromise, then } from "../maybe-promise.ts";
import type { Middleware } from "../middleware.ts";
import { Reply } from "../reply.ts";

/**
 * Finds a value for the handlers that come after: `provide("user", (c) => users.find(…))` has `c.get("user")` give
 * it, with its type. Throw an `HttpError` to refuse the request.
 */
export function provide<const Name extends string, T>(
  name: Name,
  find: (c: Context) => MaybePromise<T>,
): Middleware<{ [K in Name]: T }> {
  return (c, next) =>
    then(find(c as unknown as Context), (value) => {
      (c as Context<Record<string, unknown>>).set(name, value);
      return next();
    });
}

/** Does something before the handler. If it returns a reply, the client gets that, and the handler doesn't run. */
// biome-ignore lint/suspicious/noConfusingVoidType: a function without a return gives void
export function before(step: (c: Context) => MaybePromise<Reply | void>): Middleware {
  return (c, next) =>
    then(step(c as unknown as Context), (reply) => (reply instanceof Reply ? reply : next()));
}

/** Does something with each reply, such as to set a header. Errors are replies by then. */
export function after(step: (c: Context, reply: Reply) => MaybePromise<void>): Middleware {
  return (c, next) => then(next(), (reply) => then(step(c as unknown as Context, reply), () => reply));
}
