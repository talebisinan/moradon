import { afterEach, expect, test } from "bun:test";
import { App, HttpError, Threads, type ThreadsOptions } from "../src/index.ts";
import type * as Work from "./fixtures/thread-work.ts";

const open = new Set<Threads<typeof Work>>();
afterEach(() => {
  for (const threads of open) threads.stop();
  open.clear();
});
function start(options?: ThreadsOptions) {
  const threads = new Threads<typeof Work>(new URL("./fixtures/thread-work.ts", import.meta.url), options);
  open.add(threads);
  return threads;
}
const errorOf = (promise: Promise<unknown>) =>
  promise.then(
    () => undefined,
    (error) => error,
  );

test("functions run in other threads, with their arguments, results and errors", async () => {
  const threads = start();
  expect(await Promise.all([1, 2, 3, 4, 5].map((n) => threads.run("double", [n])))).toEqual([2, 4, 6, 8, 10]);
  expect(await threads.run("lengthOf", [new Uint8Array(3)])).toBe(3);
  const refused = await errorOf(threads.run("refuse", []));
  expect(refused).toBeInstanceOf(HttpError);
  expect(refused).toMatchObject({ status: 422, message: "not like that", headers: { "x-why": "because" } });
  expect(await errorOf(threads.run("fail", []))).toMatchObject({ message: "too much" });
  expect(await errorOf(threads.run("failOddly", []))).toBeInstanceOf(Error);
  expect(await errorOf(threads.run("lengthOf", [(() => {}) as never]))).toBeInstanceOf(Error);
  expect(String(await errorOf(threads.run("notAFunction" as never, [] as never)))).toContain("no function");
  expect(await threads.run("double", [4])).toBe(8);
});

test("requests are answered while threads work, and too many calls are refused", async () => {
  const threads = start({ threads: 1, maxWaiting: 1 });
  await threads.run("double", [1]);
  const app = new App()
    .with(threads)
    .get("/slow", async (c) => c.text(await threads.run("spin", [200])))
    .get("/fast", (c) => c.text("hi"));
  const order: string[] = [];
  const send = async (path: string) => {
    const { status } = await app.request(path);
    order.push(`${path} ${status}`);
  };
  await Promise.all([send("/slow"), send("/slow"), send("/slow"), send("/fast")]);
  expect(order.slice(2)).toEqual(["/slow 200", "/slow 200"]);
  expect(order.slice(0, 2).sort()).toEqual(["/fast 200", "/slow 503"]);
});

test("a call that nobody waits for any more ends, also while it runs", async () => {
  const threads = start({ threads: 1 });
  await threads.run("count", []);
  const running = new AbortController();
  const waiting = new AbortController();
  const [first, second] = [running, waiting].map(({ signal }) =>
    errorOf(threads.run("spin", [60_000], { signal })),
  );
  const third = threads.run("count", []);
  await Bun.sleep(20);
  waiting.abort(new Error("gone"));
  expect(await second).toMatchObject({ message: "gone" });
  running.abort(new Error("too slow"));
  expect(await first).toMatchObject({ message: "too slow" });
  // Its thread had to go, so another one starts from the beginning.
  expect(await third).toBe(1);
  expect(await errorOf(threads.run("count", [], { signal: AbortSignal.abort() }))).toBeDefined();
});

test("a thread that dies fails its call, and is replaced", async () => {
  const threads = start({ threads: 1 });
  expect(await errorOf(threads.run("leave", []))).toMatchObject({
    message: expect.stringContaining("thread"),
  });
  expect(await threads.run("double", [2])).toBe(4);
  const last = errorOf(threads.run("spin", [60_000]));
  await Bun.sleep(5);
  threads.stop();
  expect(await last).toMatchObject({ message: "the threads are stopped" });
  expect(await errorOf(threads.run("double", [2]))).toMatchObject({ message: "the threads are stopped" });
});

test("idle threads don't keep a program running", async () => {
  const [threads, work] = ["../src/index.ts", "./fixtures/thread-work.ts"].map(
    (path) => new URL(path, import.meta.url).href,
  );
  const code = `import { Threads } from "${threads}";
    console.log(await new Threads(new URL("${work}")).run("double", [21]));`;
  const program = Bun.spawn([process.execPath, "-e", code], { stdout: "pipe", timeout: 10_000 });
  expect((await new Response(program.stdout).text()).trim()).toBe("42");
  expect(await program.exited).toBe(0);
});
