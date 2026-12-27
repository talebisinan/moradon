import { expect, test } from "bun:test";
import { ShortCache } from "../src/short-cache.ts";

test("keeps what was found, for a while", async () => {
  const cache = new ShortCache<number>(0.05);
  let searches = 0;
  const search = async () => ++searches;
  expect(await Promise.all([cache.get("a", search), cache.get("a", search)])).toEqual([1, 1]);
  expect(await cache.get("a", search)).toBe(1);
  expect(await cache.get("b", search)).toBe(2);
  await Bun.sleep(60);
  expect(await cache.get("a", search)).toBe(3);
});

test("doesn't keep failures, or that there is nothing", async () => {
  const cache = new ShortCache<number>(10);
  await expect(cache.get("a", () => Promise.reject(new Error("no")))).rejects.toThrow("no");
  expect(await cache.get("a", async () => undefined)).toBeUndefined();
  expect(await cache.get("a", async () => 1)).toBe(1);
});

test("doesn't keep what was read before a change", async () => {
  const cache = new ShortCache<string>(10);
  const forgets = [() => cache.delete("a"), () => cache.deleteWhere(() => false), () => cache.clear()];
  for (const forget of forgets) {
    cache.clear();
    const { promise, resolve } = Promise.withResolvers<string>();
    const early = cache.get("a", () => promise);
    await Bun.sleep(1);
    forget();
    // Whoever asks after the change gets what is there now, even if the first search isn't over.
    expect(await cache.get("a", async () => "new")).toBe("new");
    resolve("old");
    expect(await early).toBe("old");
    expect(await cache.get("a", async () => "newer")).toBe("new");
  }
});
