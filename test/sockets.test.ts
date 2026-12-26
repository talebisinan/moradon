import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { z } from "zod";
import { type AppClient, client, http } from "../src/client.ts";
import { App, Channel, HttpError, type Middleware, type RunningApp, serve } from "../src/index.ts";

const ToServer = z.object({ text: z.string().min(1) });
const ToClient = z.object({ from: z.string(), text: z.string() });

const rooms = new Channel<z.infer<typeof ToClient>>("rooms");
const closed: [number, string][] = [];
let failOnce = false;

const setUser: Middleware<{ user: string }> = (c, next) => {
  const user = c.req.query("user");
  if (!user) throw new HttpError(401, "who are you?");
  c.set("user", user);
  c.header("x-user", user);
  return next();
};

const app = new App()
  .get("/", (c) => c.text("hello"))
  .ws("/echo", () => ({
    message: (socket, message) => socket.send(message),
    binary: (socket, bytes) => socket.sendBytes(bytes.toReversed()),
  }))
  .ws("/closing", () => ({ open: (socket) => socket.close(1000, "that's all") }))
  .ws("/open", { origins: ["https://a.example"] }, () => ({}))
  .ws("/breaking", () => ({
    open: (socket) => {
      if (failOnce) socket.send("back again");
      else socket.close(1012, "restart");
      failOnce = true;
    },
  }))
  .ws("/errors", () => ({
    message: async () => {
      throw new Error("a secret");
    },
  }))
  .use(setUser)
  .ws("/rooms/:room", { receive: ToServer, send: ToClient }, (c) => {
    const room = c.req.param("room");
    const user = c.get("user");
    return {
      open: (socket) => {
        socket.join(rooms, room);
        rooms.publish(room, { from: "server", text: `${user} is here` });
      },
      message: (socket, { text }) => rooms.publish(room, { from: user, text }, { except: socket }),
      close: (_, code, reason) => {
        closed.push([code, reason]);
      },
    };
  });

let server: RunningApp;
let api: AppClient<(typeof app)["~routes"]>;

beforeAll(async () => {
  server = await serve(app, { port: 0 });
  api = client<typeof app>(http(server.url.origin));
});
afterAll(() => server.stop());

/** Opens a plain socket, and gives the code and the reason it closes with. */
function closeOf(path: string, options: { headers?: Record<string, string>; send?: string } = {}) {
  return new Promise<[number, string]>((resolve) => {
    const socket = new WebSocket(new URL(path, server.url).href, { headers: options.headers ?? {} } as never);
    socket.onopen = () => options.send !== undefined && socket.send(options.send);
    socket.onclose = ({ code, reason }) => resolve([code, reason]);
  });
}

async function take<T>(messages: AsyncIterator<T>, count: number): Promise<T[]> {
  const taken: T[] = [];
  while (taken.length < count) taken.push((await messages.next()).value);
  return taken;
}

describe("sockets", () => {
  test("send and receive JSON, also before they are open", async () => {
    using socket = api.ws("/echo");
    const messages = socket[Symbol.asyncIterator]();
    socket.send({ a: 1 });
    socket.send("b");
    expect(await take(messages, 2)).toEqual([{ a: 1 }, "b"]);
  });

  test("send and receive bytes", async () => {
    const socket = new WebSocket(new URL("/echo", server.url).href);
    socket.binaryType = "arraybuffer";
    socket.onopen = () => socket.send(new Uint8Array([1, 2, 3]));
    const { data } = await new Promise<MessageEvent>((resolve) => {
      socket.onmessage = resolve;
    });
    expect(new Uint8Array(data)).toEqual(new Uint8Array([3, 2, 1]));
    socket.close();
  });

  test("join rooms, with the parameters and variables of the request", async () => {
    using ada = api.ws("/rooms/:room", { param: { room: "tea" }, query: { user: "ada" } });
    const toAda = ada[Symbol.asyncIterator]();
    expect(await take(toAda, 1)).toEqual([{ from: "server", text: "ada is here" }]);
    using bob = api.ws("/rooms/:room", { param: { room: "tea" }, query: { user: "bob" } });
    using eve = api.ws("/rooms/:room", { param: { room: "other" }, query: { user: "eve" } });
    const toBob = bob[Symbol.asyncIterator]();
    const toEve = eve[Symbol.asyncIterator]();
    expect(await take(toAda, 1)).toEqual([{ from: "server", text: "bob is here" }]);
    ada.send({ text: "hi" });
    bob.send({ text: "hello" });
    expect(await take(toBob, 2)).toEqual([
      { from: "server", text: "bob is here" },
      { from: "ada", text: "hi" },
    ]);
    expect(await take(toAda, 1)).toEqual([{ from: "bob", text: "hello" }]);
    expect(await take(toEve, 1)).toEqual([{ from: "server", text: "eve is here" }]);
    expect(rooms.localCount("tea")).toBe(2);
    closed.length = 0;
    ada.close();
    bob.close();
    while (closed.length < 2) await Bun.sleep(1);
    expect(rooms.localCount("tea")).toBe(0);
    expect(closed[0]![0]).toBe(1000);
  });

  test("close for messages that are invalid or no JSON", async () => {
    expect(await closeOf("/rooms/x?user=ada", { send: '{"text":""}' })).toEqual([1008, "invalid message"]);
    expect(await closeOf("/echo", { send: "{" })).toEqual([1008, "the message is no JSON"]);
  });

  test("close for unexpected errors, without their message", async () => {
    const errors = spyOn(console, "error").mockImplementation(() => {});
    expect(await closeOf("/errors", { send: "1" })).toEqual([1011, "internal server error"]);
    expect(errors).toHaveBeenCalledTimes(1);
    errors.mockRestore();
  });

  test("are refused by middleware, and for plain requests", async () => {
    const upgrade = {
      connection: "upgrade",
      upgrade: "websocket",
      "sec-websocket-version": "13",
      "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
    };
    expect((await fetch(new URL("/rooms/x", server.url), { headers: upgrade })).status).toBe(401);
    expect((await fetch(new URL("/echo", server.url))).status).toBe(426);
    expect((await app.request("/echo", { headers: upgrade })).status).toBe(426);
  });

  test("are refused to pages of other sites, unless they are listed", async () => {
    const from = (origin: string) => ({ headers: { origin }, send: "1" });
    expect((await closeOf("/closing", from("https://evil.example")))[0]).not.toBe(1000);
    expect(await closeOf("/closing", from(server.url.origin))).toEqual([1000, "that's all"]);
    const listed = new WebSocket(new URL("/open", server.url).href, {
      headers: { origin: "https://a.example" },
    } as never);
    await new Promise((resolve) => {
      listed.onopen = resolve;
    });
    listed.close();
  });

  test("a client connects again after a break, but not after a proper end", async () => {
    using breaking = api.ws("/breaking");
    const closes: boolean[] = [];
    breaking.on("close", ({ willReconnect }) => closes.push(willReconnect));
    expect(await take(breaking[Symbol.asyncIterator](), 1)).toEqual(["back again"]);
    expect(closes).toEqual([true]);
    const messages: unknown[] = [];
    for await (const message of api.ws("/closing")) messages.push(message);
    expect(messages).toEqual([]);
  });
});
