import { expect, test } from "bun:test";
import { CallTimeoutError, withTimeout } from "../src/timeout.ts";

test("each promise has its own time, in whatever order they start and end", async () => {
  const ended: string[] = [];
  const run = async (name: string, timeoutMs: number, takesMs: number) => {
    try {
      await withTimeout(Bun.sleep(takesMs), timeoutMs);
      ended.push(name);
    } catch (error) {
      expect(error).toBeInstanceOf(CallTimeoutError);
      ended.push(`${name} late`);
    }
  };
  await Promise.all([
    run("a", 90, 200),
    run("b", 30, 200),
    run("c", 200, 5),
    run("d", 60, 200),
    run("e", 0, 120),
  ]);
  expect(ended).toEqual(["c", "b late", "d late", "a late", "e"]);
});

test("a failure is passed on", async () => {
  await expect(withTimeout(Promise.reject(new RangeError("mine")), 1000)).rejects.toThrow("mine");
});
