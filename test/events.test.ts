import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { client, http } from "../src/client.ts";
import { App, Channel, type RunningApp, serve } from "../src/index.ts";
import { shm } from "../src/shm/index.ts";

const channel = new Channel<{ n: number; at: Date }>("channel");
let generatorEnded = false;

const app = new App()
  .get("/live", (c) => c.events(channel.listen("numbers")))
  .get("/count", (c) =>
    c.events(async function* () {
      yield 1;
      yield "two\n\nlines";
    }),
  )
  .get("/slow", (c) =>
    c.events(async function* (signal) {
      signal.addEventListener("abort", () => {
        generatorEnded = true;
      });
      yield 1;
      await Bun.sleep(60_000);
    }),
  );

const path = `/tmp/moradon-events-${process.pid}.sock`;
let server: RunningApp;
beforeAll(async () => {
  server = await serve(app, { port: 0, shm: path });
});
afterAll(() => server.stop());

const until = async (isDone: () => boolean) => {
  while (!isDone()) await Bun.sleep(1);
};

describe("events", () => {
  test("arrive while the reply goes on, and stop with the client", async () => {
    const { ok, body } = await client<typeof app>(http(server.url.origin)).get("/live");
    if (!ok) throw new Error("refused");
    await until(() => channel.localCount("numbers") === 1);
    const at = new Date(0);
    channel.publish("numbers", { n: 1, at });
    const seen: number[] = [];
    for await (const { n, at } of body) {
      expect(at).toBe("1970-01-01T00:00:00.000Z");
      seen.push(n);
      if (n === 3) break;
      channel.publish("numbers", { n: n + 1, at: new Date(0) });
    }
    expect(seen).toEqual([1, 2, 3]);
    await until(() => channel.localCount("numbers") === 0);
  });

  test("end with their source", async () => {
    const { body } = await client<typeof app>(http(server.url.origin)).get("/count");
    const seen: unknown[] = [];
    for await (const value of body as AsyncIterable<unknown>) seen.push(value);
    expect(seen).toEqual([1, "two\n\nlines"]);
  });

  test("tell a generator that waits when the client has gone", async () => {
    const abort = new AbortController();
    const response = await fetch(new URL("/slow", server.url), { signal: abort.signal });
    await response.body!.getReader().read();
    abort.abort();
    await until(() => generatorEnded);
  });

  test("are refused over shared memory, and leave their channel", async () => {
    using connection = shm(path);
    expect((await client<typeof app>(connection).get("/live")).status).toBe(501);
    expect(channel.localCount("numbers")).toBe(0);
  });
});

/** The first event of a stream, after the ping that it starts with. */
async function firstEvent(response: Response): Promise<string> {
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  for (;;) {
    const { value } = await reader.read();
    const text = decoder.decode(value);
    if (text.startsWith("data: ")) {
      await reader.cancel();
      return text;
    }
  }
}

describe("Channel", () => {
  test("goes on if a listener fails, and forgets those who leave", () => {
    const errors = spyOn(console, "error").mockImplementation(() => {});
    const seen: string[] = [];
    const channel = new Channel<string>("channel");
    channel.subscribe("a", () => {
      throw new Error("mine");
    });
    const leave = channel.subscribe("a", (message) => seen.push(message));
    channel.publish("a", "1");
    channel.publish("b", "2");
    leave();
    channel.publish("a", "3");
    expect(seen).toEqual(["1"]);
    expect(errors).toHaveBeenCalledTimes(2);
    errors.mockRestore();
  });

  test("makes JSON once of a message that several event streams send on", async () => {
    const channel = new Channel<{ marker: string }>("once");
    const app = new App().get("/", (c) => c.events(channel.listen("a")));
    const responses = [await app.request("/"), await app.request("/"), await app.request("/")];
    const stringify = spyOn(JSON, "stringify");
    channel.publish("a", { marker: "once" });
    const texts = await Promise.all(responses.map(firstEvent));
    const conversions = stringify.mock.calls.filter(([value]) => (value as any)?.marker === "once");
    stringify.mockRestore();
    expect(texts).toEqual(Array(3).fill('data: {"marker":"once"}\n\n'));
    expect(conversions).toHaveLength(1);
  });

  test("lets a loop around it filter and change what event streams send", async () => {
    const channel = new Channel<{ n: number; secret?: string }>("changed");
    const app = new App()
      .get("/changed", (c) =>
        c.events(async function* () {
          for await (const message of channel.listen("a")) {
            if (message.n === 1) continue;
            // The same object, changed in place.
            delete message.secret;
            yield message;
          }
        }),
      )
      .get("/all", (c) => c.events(channel.listen("a")));
    const all = await app.request("/all");
    const changed = await app.request("/changed");
    // The generator only starts to listen once someone reads.
    const first = firstEvent(changed);
    await until(() => channel.localCount("a") === 2);
    channel.publish("a", { n: 1, secret: "x" });
    channel.publish("a", { n: 2, secret: "y" });
    expect(await first).toBe('data: {"n":2}\n\n');
    expect(await firstEvent(all)).toBe('data: {"n":1,"secret":"x"}\n\n');
  });

  test("ends a loop that is too slow, after what it has kept", async () => {
    const channel = new Channel<number>("channel");
    const loop = channel.listen("a");
    for (let i = 0; i < 2000; i++) channel.publish("a", i);
    expect(channel.localCount("a")).toBe(0);
    let count = 0;
    for await (const _ of loop) count++;
    expect(count).toBe(1024);
  });
});
