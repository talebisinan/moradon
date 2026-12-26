/** A value that may already be there. Keeping it so spares a synchronous handler the event loop. */
export type MaybePromise<T> = T | Promise<T>;

/** Applies `next` to a value, at once if the value is already there. */
export function then<T, U>(value: MaybePromise<T>, next: (value: T) => MaybePromise<U>): MaybePromise<U> {
  return value instanceof Promise ? value.then(next) : next(value);
}
