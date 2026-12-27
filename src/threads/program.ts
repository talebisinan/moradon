/** The program of a thread, which calls one function after the other. */
import { HttpError } from "../errors.ts";
import type { Outcome, Task } from "./protocol.ts";

declare const self: Worker;

self.onmessage = async ({ data }: MessageEvent<Task>) => {
  const { id } = data;
  const send = (outcome: Outcome) => self.postMessage(outcome);
  try {
    send({ id, value: await call(data) });
  } catch (error) {
    if (error instanceof HttpError) {
      const { status, message, headers } = error;
      return send({ id, httpError: { status, message, headers } });
    }
    try {
      send({ id, error });
    } catch {
      // It has something in it that can't be sent.
      send({ id, error: new Error(String(error)) });
    }
  }
};

async function call({ module, name, args }: Task): Promise<unknown> {
  const functions = await import(module);
  if (typeof functions[name] !== "function") throw new TypeError(`${module} exports no function "${name}"`);
  return functions[name](...args);
}
