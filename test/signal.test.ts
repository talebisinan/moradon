import { afterAll, beforeEach, expect, spyOn, test } from "bun:test";
import { App, Channel, Database, fetch, Jobs, serve, Threads, timeout } from "../src/index.ts";
import type * as Work from "./fixtures/thread-work.ts";

/** Answers after a while, and notes which requests were called off before that. */
const seen: string[] = [];
const SLOW_MS = 150;
const other = Bun.serve({
  port: 0,
  async fetch(request) {
    const { pathname } = new URL(request.url);
    request.signal.addEventListener("abort", () => seen.push(`${pathname} called off`));
    await Bun.sleep(SLOW_MS);
    if (!request.signal.aborted) seen.push(`${pathname} done`);
    return new Response("late");
  },
});
afterAll(() => other.stop(true));
beforeEach(() => {
  seen.length = 0;
});
const slow = (name: string, init?: RequestInit) => fetch(new URL(name, other.url), init);
const settled = () => Bun.sleep(SLOW_MS * 2);

test.each([true, false])("a request ends when its client has gone, logged: %p", async (logRequests) => {
  const app = new App()
    .get("/", async (c) => c.text(await (await slow("/usual")).text()))
    .get("/kept", async (c) => c.text(await (await slow("/kept", { signal: null })).text()));
  await using server = await serve(app, { port: 0, logRequests, signals: false });
  using errors = spyOn(console, "error").mockImplementation(() => {});
  await Promise.all(
    ["/", "/kept"].map((path) =>
      globalThis.fetch(new URL(path, server.url), { signal: AbortSignal.timeout(50) }).catch(() => {}),
    ),
  );
  await settled();
  expect(seen.sort()).toEqual(["/kept done", "/usual called off"]);
  // People leave all the time, which is no error.
  expect(errors).not.toHaveBeenCalled();
});

test("requests at the same time each have a signal of their own", async () => {
  const app = new App().get("/:name", async (c) => {
    await slow(`/${c.req.param("name")}`);
    return c.text("fine");
  });
  await using server = await serve(app, { port: 0, signals: false });
  const send = (name: string, signal?: AbortSignal) =>
    globalThis.fetch(new URL(name, server.url), { signal }).then(
      ({ status }) => status,
      () => 0,
    );
  const answers = await Promise.all([send("/a", AbortSignal.timeout(50)), send("/b"), send("/c")]);
  expect(answers).toEqual([0, 200, 200]);
  await settled();
  expect(seen.sort()).toEqual(["/a called off", "/b done", "/c done"]);
});

test("a request that takes too long ends what it waits for, also in threads", async () => {
  using threads = new Threads<typeof Work>(new URL("./fixtures/thread-work.ts", import.meta.url), {
    threads: 1,
  });
  await threads.run("count", []);
  const app = new App()
    .use(timeout(0.05))
    .get("/fetch", async (c) => c.text(await (await slow("/late")).text()))
    .get("/thread", async (c) => c.text(await threads.run("spin", [60_000])));
  const answers = await Promise.all(["/fetch", "/thread"].map((path) => app.request(path)));
  expect(answers.map(({ status }) => status)).toEqual([503, 503]);
  await settled();
  expect(seen).toEqual(["/late called off"]);
  // The thread had to go, so another one starts from the beginning.
  expect(await threads.run("count", [])).toBe(1);
});

test("a signal of one's own counts too", async () => {
  const app = new App().get("/", async (c) => {
    const own = AbortSignal.timeout(50);
    const [first, second] = await Promise.allSettled([
      slow("/own", { signal: own }),
      fetch(new Request(new URL("/request", other.url), { signal: own })),
    ]);
    return c.json([first.status, second.status]);
  });
  expect(await (await app.request("/")).json()).toEqual(["rejected", "rejected"]);
  await settled();
});

test("what goes on after the reply isn't called off", async () => {
  const app = new App()
    .get("/", (c) => {
      void slow("/after").catch(() => {});
      return c.text("done");
    })
    .get("/waits", async (c) => {
      void slow("/after-waiting").catch(() => {});
      await Bun.sleep(5);
      return c.text("done");
    });
  await using server = await serve(app, { port: 0, signals: false });
  for (const path of ["/", "/waits"]) {
    const reply = await globalThis.fetch(new URL(path, server.url), { headers: { connection: "close" } });
    expect(await reply.text()).toBe("done");
  }
  await settled();
  expect(seen.sort()).toEqual(["/after done", "/after-waiting done"]);
});

test("a socket's events aren't called off by the request that opened it", async () => {
  const app = new App().ws("/", () => ({
    open: async (socket) => socket.send(await (await slow("/open")).text()),
  }));
  await using server = await serve(app, { port: 0, signals: false });
  const socket = new WebSocket(server.url);
  const message = await new Promise<string>((resolve) => {
    socket.onmessage = ({ data }) => resolve(data);
    socket.onclose = () => resolve("closed");
  });
  socket.close();
  expect(message).toBe('"late"');
});

test("those who hear of something go on when its request is called off", async () => {
  const news = new Channel<number>("signal-test");
  using _ = { [Symbol.dispose]: news.subscribe("x", () => void slow("/subscriber").catch(() => {})) };
  const app = new App().use(timeout(0.05)).get("/", async (c) => {
    news.publish("x", 1);
    await slow("/publisher");
    return c.text("");
  });
  expect((await app.request("/")).status).toBe(503);
  await settled();
  expect(seen.sort()).toEqual(["/publisher called off", "/subscriber done"]);
});

test("a call of another app within a request has its own time", async () => {
  const inner = new App()
    .use(timeout(0.05))
    .get("/", async (c) => c.text(await (await slow("/inner")).text()));
  const outer = new App().get("/", async (c) => {
    const { status } = await inner.request("/");
    await slow("/outer");
    return c.json(status);
  });
  expect(await (await outer.request("/")).json()).toBe(503);
  await settled();
  expect(seen.sort()).toEqual(["/inner called off", "/outer done"]);
});

test("a job ends what it waits for, whoever added it", async () => {
  await using database = new Database("sqlite://:memory:");
  const jobs = new Jobs({ database });
  const job = jobs.define("slow", async () => void (await slow("/job")), {
    timeoutSeconds: 0.05,
    attempts: 1,
  });
  await job.add(undefined);
  await jobs.runDue();
  await settled();
  expect(seen).toEqual(["/job called off"]);
  expect(await jobs.failed()).toMatchObject([{ error: "the job took too long" }]);
});

test("without a request, it is the usual fetch", async () => {
  expect(await (await slow("/plain")).text()).toBe("late");
});
