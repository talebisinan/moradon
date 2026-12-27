/** What the tests run in other threads. */
import { HttpError } from "../../src/index.ts";

let calls = 0;

export const double = (n: number) => n * 2;
export const count = () => ++calls;
export const lengthOf = async (bytes: Uint8Array) => bytes.length;

export function spin(ms: number): string {
  const end = performance.now() + ms;
  while (performance.now() < end);
  return "done";
}

export function refuse(): never {
  throw new HttpError(422, "not like that", { headers: { "x-why": "because" } });
}

export function fail(): never {
  throw new RangeError("too much");
}

export const failOddly = () => {
  throw { run: () => {} };
};

export const leave = () => process.exit(1);
export const notAFunction = 1;
