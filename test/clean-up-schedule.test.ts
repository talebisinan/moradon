import { afterEach, expect, setSystemTime, test } from "bun:test";
import { CleanUpSchedule } from "../src/clean-up-schedule.ts";

afterEach(() => setSystemTime());

test("a clean-up is due at once, and then once in each interval", () => {
  const schedule = new CleanUpSchedule(100);
  expect([1000, 1099, 1100, 1101].map((now) => schedule.takeIfDue(now))).toEqual([true, false, true, false]);
});

test("a clean-up that waits first is due once the first interval is over", () => {
  setSystemTime(new Date(1000));
  const schedule = new CleanUpSchedule(100, { waitsFirst: true });
  expect([1000, 1099, 1100].map((now) => schedule.takeIfDue(now))).toEqual([false, false, true]);
});
