import { signalFor } from "./current.ts";

type Input = Parameters<typeof globalThis.fetch>[0];

/**
 * The usual `fetch`, which also ends with the request or the job that calls it: when the client has gone, or the
 * time is up. A `signal` of your own counts too. With `signal: null` it goes on regardless, for what has to arrive
 * once it was begun, such as a payment.
 */
export function fetch(input: Input, init?: RequestInit): Promise<Response> {
  const given = init?.signal === undefined && input instanceof Request ? input.signal : init?.signal;
  const signal = signalFor(given);
  return globalThis.fetch(input, signal ? { ...init, signal } : init);
}
