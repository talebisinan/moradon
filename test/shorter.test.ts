import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { z } from "zod";
import {
  App,
  type Bus,
  type BusSubscriber,
  Channel,
  Database,
  HttpError,
  Jobs,
  type Resource,
  serve,
} from "../src/index.ts";

class Missing extends Error {}
class MissingRoom extends Missing {}
class Taken extends Error {}
const fail = (error: unknown) => () => {
  throw error;
};
const answerOf = async (app: Pick<App<any, any, any>, "request">, path = "/") => {
  const reply = await app.request(path);
  return [reply.status, await reply.json()];
};

describe("the status of a class of errors", () => {
  test("goes by the most specific class, in any order", async () => {
    const app = new App()
      .onError(Missing, 404)
      .onError(MissingRoom, 410)
      .onError(Taken, 409)
      .get("/", fail(new Missing("no such thing")))
      .get("/room", fail(new MissingRoom("no such room")))
      .get("/taken", async () => fail(new Taken("too late"))());
    expect(await answerOf(app)).toEqual([404, { error: "no such thing" }]);
    expect(await answerOf(app, "/room")).toEqual([410, { error: "no such room" }]);
    expect(await answerOf(app, "/taken")).toEqual([409, { error: "too late" }]);
  });

  test("leaves the rest to the function, and then to the app around", async () => {
    const inner = new App()
      .onError((error, c) => {
        if (error instanceof RangeError) return c.json("function", 400);
      })
      .onError(Missing, 404)
      .get("/range", fail(new RangeError("no")))
      .get("/taken", fail(new Taken("outer")))
      .get("/missing", fail(new Missing("inner")))
      .get("/teapot", fail(new HttpError(418, "short and stout")))
      .get("/text", fail("no error at all"));
    const app = new App().onError(Taken, 409).onError(Missing, 400).route("/in", inner);
    expect(await answerOf(app, "/in/range")).toEqual([400, "function"]);
    expect(await answerOf(app, "/in/taken")).toEqual([409, { error: "outer" }]);
    expect(await answerOf(app, "/in/missing")).toEqual([404, { error: "inner" }]);
    expect(await answerOf(app, "/in/teapot")).toEqual([418, { error: "short and stout" }]);
    expect(await answerOf(app, "/nowhere")).toEqual([404, { error: "not found" }]);
    using _ = spyOn(console, "error").mockImplementation(() => {});
    expect((await answerOf(app, "/in/text"))[0]).toBe(500);
  });

  test("is logged if the server is to blame", async () => {
    using errors = spyOn(console, "error").mockImplementation(() => {});
    const app = new App().onError(Taken, 503).get("/", fail(new Taken("later")));
    expect(await answerOf(app)).toEqual([503, { error: "later" }]);
    expect(errors).toHaveBeenCalledTimes(1);
  });

  test("has to make sense", () => {
    expect(() => new App().onError(Taken, 200)).toThrow(RangeError);
    expect(() => new App().onError(Taken, 409).onError(Taken, 404)).toThrow("Taken has a status already");
  });
});

test("handlers get the checked inputs, with their types", async () => {
  const Id = z.object({ id: z.coerce.number<string>() });
  const app = new App()
    .post(
      "/:id",
      { param: Id, query: z.object({ q: z.string() }), json: z.object({ on: z.boolean() }) },
      (c, { param, query, json }) => {
        const all: { id: number; q: string; on: boolean } = { ...param, ...query, ...json };
        return c.json({ ...all, isSame: c.req.valid("json") === json });
      },
    )
    // @ts-expect-error there is no schema for it
    .get("/", { docs: {} }, (c, { json }) => c.json(json ?? null));
  const reply = await app.request("/7?q=x", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: '{"on":true}',
  });
  expect(await reply.json()).toEqual({ id: 7, q: "x", on: true, isSame: true });
});

describe("what a resource uses", () => {
  const order: string[] = [];
  afterEach(() => {
    order.length = 0;
  });
  const resource = (name: string, uses: Resource[] = []): Resource => ({
    uses,
    start: () => order.push(`+${name}`),
    stop: () => order.push(`-${name}`),
  });

  test("starts before it and stops after it, once", async () => {
    const database = resource("database");
    const jobs = resource("jobs", [database]);
    const app = new App()
      .route("/a", new App().with(jobs))
      .with(resource("bus", [database]))
      .with(database);
    await app["~start"]();
    await app["~stop"]();
    expect(order).toEqual(["+database", "+jobs", "+bus", "-bus", "-jobs", "-database"]);
  });

  test("comes along with jobs", async () => {
    const database = new Database("sqlite://:memory:");
    const server = await serve(new App().with(new Jobs({ database })), { port: 0, signals: false });
    await server.stop();
    await expect(database.start()).rejects.toThrow("closed");
  });
});

describe("the bus of an app", () => {
  /** Several of these on one wire are like processes. */
  class FakeBus implements Bus, Resource {
    readonly channelBus = this;
    readonly sent: string[] = [];
    readonly #subscribers = new Map<string, BusSubscriber>();
    publish(channel: string, topic: string, json: string): void {
      this.sent.push(`${channel} ${topic} ${json}`);
    }
    async subscribe(channel: string, subscriber: BusSubscriber): Promise<void> {
      this.#subscribers.set(channel, subscriber);
    }
    receive(channel: string, topic: string, json: string): void {
      this.#subscribers.get(channel)?.receive(topic, json);
    }
  }

  test("carries all channels while the app is served, also those that were in use before", async () => {
    const [bus, own] = [new FakeBus(), new FakeBus()];
    const early = new Channel<number>("early");
    const special = new Channel<number>("special", { bus: own });
    const got: number[] = [];
    const stop = early.subscribe("x", (n) => got.push(n));
    early.publish("x", 1);
    const server = await serve(new App().with(bus), { port: 0, signals: false });
    early.publish("x", 2);
    special.publish("x", 3);
    bus.receive("early", "x", "4");
    expect(bus.sent).toEqual(["early x 2"]);
    expect(own.sent).toEqual(["special x 3"]);
    await server.stop();
    early.publish("x", 5);
    bus.receive("early", "x", "6");
    expect(bus.sent).toHaveLength(1);
    expect(got).toEqual([1, 2, 4, 5]);
    stop();
  });

  test("goes if the app doesn't start", async () => {
    const bus = new FakeBus();
    const app = new App().with(bus).with({ start: fail(new Error("no")) });
    await expect(serve(app, { port: 0, signals: false })).rejects.toThrow("no");
    new Channel<number>("after").publish("x", 1);
    expect(bus.sent).toEqual([]);
  });

  /** An app that sends by all the ways there are, by a channel of its own. */
  function appWith(bus: Bus | undefined, name: string) {
    const channel = new Channel<string>(name);
    const app = new App()
      .with(bus && { channelBus: bus })
      .get("/", (c) => {
        channel.publish("x", "request");
        return c.text("");
      })
      .ws("/ws", () => ({
        open: (socket) => {
          channel.publish("x", "open");
          socket.send("ready");
        },
      }));
    return { app, channel };
  }
  const start = (app: App<any, any, any>) => serve(app, { port: 0, signals: false });
  async function useSocket(url: URL): Promise<void> {
    const socket = new WebSocket(new URL("/ws", url));
    await new Promise((resolve) => {
      socket.onmessage = resolve;
    });
    socket.close();
  }

  test("is the one of the app whose code runs, also with several in a process", async () => {
    using warnings = spyOn(console, "error").mockImplementation(() => {});
    const buses = [new FakeBus(), new FakeBus()] as const;
    // All are made before any is served, so that only their code tells them apart.
    const apps = [appWith(buses[0], "a"), appWith(buses[1], "b"), appWith(undefined, "c")];
    const servers = [];
    for (const { app } of apps) servers.push(await start(app));
    for (const { url } of servers.toReversed()) {
      await fetch(url);
      await useSocket(url);
    }
    expect(buses[0].sent).toEqual(['a x "request"', 'a x "open"']);
    expect(buses[1].sent).toEqual(['b x "request"', 'b x "open"']);
    expect(warnings).not.toHaveBeenCalled();
    // Outside of requests, a channel still knows its app, and so do those who listened before.
    apps[1]!.channel.publish("x", "later");
    expect(buses[1].sent.at(-1)).toBe('b x "later"');
    await servers[0]!.stop();
    apps[1]!.channel.publish("x", "still");
    expect(buses[1].sent.at(-1)).toBe('b x "still"');
    expect(buses[0].sent).toHaveLength(2);
    await Promise.all(servers.map((server) => server.stop()));
  });

  test("reaches those who listened before it was clear whose channel it is", async () => {
    using warnings = spyOn(console, "error").mockImplementation(() => {});
    const [first, second] = [new FakeBus(), new FakeBus()];
    const { app, channel } = appWith(second, "unclear");
    const got: string[] = [];
    const stop = channel.subscribe("x", (text) => got.push(text));
    const servers = [await start(new App().with(first)), await start(app)];
    // Nothing could tell yet, so it says which channel needs a bus.
    expect(String(warnings.mock.calls)).toContain('"channel":"unclear"');
    await fetch(servers[1]!.url);
    second.receive("unclear", "x", '"right"');
    first.receive("unclear", "x", '"wrong"');
    expect(got).toEqual(["request", "right"]);
    stop();
    await Promise.all(servers.map((server) => server.stop()));
  });

  test("needs no guess for an app that is made and served after another", async () => {
    using warnings = spyOn(console, "error").mockImplementation(() => {});
    const [first, second] = [new FakeBus(), new FakeBus()];
    const servers = [await start(new App().with(first))];
    const { app, channel } = appWith(second, "made-later");
    const stop = channel.subscribe("x", () => {});
    servers.push(await start(app));
    channel.publish("x", "outside");
    expect([first.sent, second.sent]).toEqual([[], ['made-later x "outside"']]);
    stop();
    expect(warnings).not.toHaveBeenCalled();
    await Promise.all(servers.map((server) => server.stop()));
  });

  test("is known to what a resource does by itself, and to jobs", async () => {
    const [first, second] = [new FakeBus(), new FakeBus()];
    const channel = new Channel<string>("by-itself");
    await using database = new Database("sqlite://:memory:");
    const jobs = new Jobs({ database });
    const done = Promise.withResolvers<void>();
    const job = jobs.define("tell", () => {
      channel.publish("x", "job");
      done.resolve();
    });
    const app = new App().with(second).with(jobs);
    const servers = [await start(new App().with(first)), await start(app)];
    await job.add();
    await done.promise;
    expect([first.sent, second.sent]).toEqual([[], ['by-itself x "job"']]);
    await Promise.all(servers.map((server) => server.stop()));
  });
});
