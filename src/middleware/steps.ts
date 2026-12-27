/** Middleware for when all that it does comes before or after the handler. */
import type { Context } from "../context.ts";
import { type MaybePromise, then } from "../maybe-promise.ts";
import type { Next, Step } from "../middleware.ts";
import { Reply } from "../reply.ts";

/** The types of these say more than those of a plain function, but only to the compiler. */
const asStep = <Reads, Adds>(run: (c: Context<Reads>, next: Next) => MaybePromise<Reply>) =>
  run as Step<Reads, Adds>;

/**
 * Finds a value for the handlers that come after: `provide("user", (c) => users.find(…))` has `c.get("user")` give
 * it, with its type. Throw an `HttpError` to refuse the request.
 *
 * In `app.use`, the function knows what earlier middleware has set, such as a session. Outside of it, name that:
 * `provide("user", (c: Context<{ session: Session<User> }>) => …)`.
 */
export function provide<const Name extends string, T, Reads = {}>(
  name: Name,
  find: (c: Context<Reads>) => MaybePromise<T>,
): Step<Reads, { [K in Name]: T }> {
  return asStep((c, next) =>
    then(find(c), (value) => {
      (c as Context<any>).set(name, value);
      return next();
    }),
  );
}

/** Does something before the handler. If it returns a reply, the client gets that, and the handler doesn't run. */
// biome-ignore lint/suspicious/noConfusingVoidType: a function without a return gives void
export function before<Reads = {}>(step: (c: Context<Reads>) => MaybePromise<Reply | void>): Step<Reads> {
  return asStep((c, next) => then(step(c), (reply) => (reply instanceof Reply ? reply : next())));
}

/** Does something with each reply, such as to set a header. Errors are replies by then. */
export function after<Reads = {}>(
  step: (c: Context<Reads>, reply: Reply) => MaybePromise<void>,
): Step<Reads> {
  return asStep((c, next) => then(next(), (reply) => then(step(c, reply), () => reply)));
}
