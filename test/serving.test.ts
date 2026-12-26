import { describe, expect, test } from "bun:test";
import { CallTimeoutError, client, http } from "../src/client.ts";
import { App, files, rateLimit, secureHeaders, serve } from "../src/index.ts";
import { shm } from "../src/shm/index.ts";
import page from "./fixtures/page/index.html";

const PUBLIC = new URL("./fixtures/public", import.meta.url).pathname;

describe("files", () => {
  const app = new App().get("/assets/*", files(PUBLIC));

  test("have a type and an ETag, which spares sending them again", async () => {
    const response = await app.request("/assets/app.js");
    expect(response.headers.get("content-type")).toContain("text/javascript");
    expect(await response.text()).toContain("app");
    const etag = response.headers.get("etag")!;
    const again = await app.request("/assets/app.js", { headers: { "if-none-match": `"x", ${etag}` } });
    expect(again.status).toBe(304);
    expect(await again.text()).toBe("");
  });

  test("of a folder are its index.html", async () => {
    expect(await (await app.request("/assets/docs")).text()).toContain("docs");
  });

  test("outside of the folder, hidden or missing, aren't found", async () => {
    const paths = [
      "..%2fshop.ts",
      "%2e%2e%2fshop.ts",
      "docs/..%2f..%2fshop.ts",
      ".env",
      "docs/%2eenv",
      "x",
      "a%00b",
      "",
    ];
    for (const path of paths) expect((await app.request(`/assets/${path}`)).status).toBe(404);
  });
});

test("rateLimit refuses one client, not the others", async () => {
  const limit = rateLimit({ name: "all", limit: 2, windowSeconds: 60, key: (c) => c.req.header("x-client") });
  const app = new App().use(limit).get("/", (c) => c.text(""));
  const from = (client: string) => app.request("/", { headers: { "x-client": client } });
  const statuses = [await from("a"), await from("a"), await from("b"), await from("a")].map((r) => r.status);
  expect(statuses).toEqual([200, 200, 200, 429]);
  expect(Number((await from("a")).headers.get("retry-after"))).toBeGreaterThan(50);
  expect((await app.request("/")).status).toBe(200);
});

test("secureHeaders leaves what the route has set", async () => {
  const app = new App().use(secureHeaders({ contentSecurityPolicy: "default-src 'self'" })).get("/", (c) => {
    c.header("x-frame-options", "DENY");
    return c.text("");
  });
  const { headers } = await app.request("/");
  expect(headers.get("x-frame-options")).toBe("DENY");
  expect(headers.get("x-content-type-options")).toBe("nosniff");
  expect(headers.get("content-security-policy")).toBe("default-src 'self'");
});

describe("serve", () => {
  test("serves pages, HTTP and shared memory at once", async () => {
    const path = `/tmp/moradon-serve-${process.pid}.sock`;
    const app = new App()
      .page("/", page)
      .get("/ip", (c) => c.json(c.req.ip ?? null))
      .post("/size", async (c) => c.json((await c.req.bytes()).length));
    await using server = await serve(app, { port: 0, maxBodyBytes: 1000, shm: path });
    const html = await (await fetch(server.url)).text();
    expect(html).toContain("<title>page</title>");
    const script = /src="([^"]+\.js)"/.exec(html)![1]!;
    expect(await (await fetch(new URL(script, server.url))).text()).toContain("document.title");
    expect((await client<typeof app>(http(server.url.origin)).get("/ip")).body).toMatch(/127\.0\.0\.1|::1/);
    using connection = shm(path);
    expect((await client<typeof app>(connection).get("/ip")).body).toBeNull();
    const large = await fetch(new URL("/size", server.url), { method: "POST", body: "x".repeat(2000) });
    expect(large.status).toBe(413);
  });

  test("answers what is under way before it stops", async () => {
    const app = new App().get("/", async (c) => {
      await Bun.sleep(50);
      return c.text("done");
    });
    const server = await serve(app, { port: 0 });
    const response = fetch(server.url);
    await Bun.sleep(20);
    await server.stop();
    expect(await (await response).text()).toBe("done");
  });
});

test("a request may leave out the host, as health checks of HTTP/1.0 do", async () => {
  const app = new App().get("/search", (c) => c.json({ path: c.req.path, q: c.req.query("q") }));
  await using server = await serve(app, { port: 0, signals: false });
  const { promise, resolve } = Promise.withResolvers<string>();
  let answer = "";
  await Bun.connect({
    hostname: "localhost",
    port: Number(server.url.port),
    socket: {
      open: (socket) => void socket.write("GET /search?q=http://a/b HTTP/1.0\r\n\r\n"),
      data: (_, bytes) => {
        answer += bytes.toString();
        if (answer.includes("}")) resolve(answer);
      },
      close: () => resolve(answer),
    },
  });
  expect(await promise).toContain('{"path":"/search","q":"http://a/b"}');
});

test("calls end after their time, and the connection goes on", async () => {
  const path = `/tmp/moradon-timeout-${process.pid}.sock`;
  const app = new App()
    .get("/slow", async (c) => {
      await Bun.sleep(60);
      return c.text("slow");
    })
    .get("/", (c) => c.text("fast"));
  await using server = await serve(app, { port: 0, shm: path });
  using sharedMemory = shm(path);
  for (const connection of [sharedMemory, http(server.url.origin), http("http://localhost", app.fetch)]) {
    const api = client<typeof app>(connection, { timeoutMs: 20 });
    await expect(api.get("/slow")).rejects.toThrow(CallTimeoutError);
    expect((await api.get("/")).body).toBe("fast");
    expect((await api.get("/slow", { timeoutMs: 1000 })).body).toBe("slow");
  }
});

test("a page with links of its own opens for all paths without a route", async () => {
  const app = new App()
    .page("/*", page)
    .get("/api/users/:id", (c) => c.json(c.req.param("id")))
    .ws("/api/echo", () => ({ message: (socket, message) => socket.send(message) }));
  await using server = await serve(app, { port: 0, signals: false });
  const get = async (path: string) => (await fetch(new URL(path, server.url))).text();
  expect(await get("/")).toContain("<title>page</title>");
  expect(await get("/orders/7")).toContain("<title>page</title>");
  expect(await get("/api/users/7")).toBe('"7"');
  const socket = new WebSocket(new URL("/api/echo", server.url).href);
  socket.onopen = () => socket.send('"hi"');
  const { data } = await new Promise<MessageEvent>((resolve) => socket.addEventListener("message", resolve));
  expect(data).toBe('"hi"');
  expect(Object.keys(new App().page("/app/*", page).routes)).toEqual(["/app/*", "/app"]);
});

test("the client for browsers has nothing of the server's", async () => {
  const client = new URL("../src/client.ts", import.meta.url).pathname;
  const { outputs, metafile } = await Bun.build({ entrypoints: [client], target: "browser", metafile: true });
  const modules = Object.keys(metafile!.inputs).map((path) => path.split("/src/").at(-1)!);
  expect(modules.filter((path) => /^(node|bun):|^(log|app|events)\.ts$/.test(path))).toEqual([]);
  expect(outputs[0]!.size).toBeLessThan(30_000);
});

const SECURE = {
  "cross-origin-opener-policy": "same-origin",
  "referrer-policy": "strict-origin-when-cross-origin",
  "x-content-type-options": "nosniff",
  "x-frame-options": "SAMEORIGIN",
};

test("replies have their headers and the secure ones, each time", async () => {
  const app = new App()
    .get("/json", (c) => c.json(1))
    .get("/nothing", (c) => c.body(null, 204))
    .get("/own", (c) => {
      c.header("x-frame-options", "DENY");
      return c.text("");
    });
  await using server = await serve(app, { port: 0, signals: false, logRequests: false });
  const expected = {
    "/json": { status: 200, headers: { ...SECURE, "content-type": "application/json" } },
    "/nothing": { status: 204, headers: SECURE },
    "/own": {
      status: 200,
      headers: { ...SECURE, "content-type": "text/plain; charset=utf-8", "x-frame-options": "DENY" },
    },
  };
  for (const [path, { status, headers }] of Object.entries(expected)) {
    for (let i = 0; i < 2; i++) {
      const direct = await app.request(path);
      expect(direct.status).toBe(status);
      expect(direct.headers.toJSON()).toEqual(headers);
      // What is changed on one response mustn't show on the next.
      direct.headers.set("x-changed", "yes");
      const overHttp = await fetch(new URL(path, server.url));
      expect(overHttp.headers.toJSON()).toMatchObject(headers);
      expect(overHttp.headers.has("x-changed")).toBe(false);
    }
  }
});

test("each server of an app keeps its own proxies and time for requests", async () => {
  const app = new App()
    .get("/ip", (c) => c.text(c.req.ip ?? ""))
    .get("/slow", async (c) => {
      await Bun.sleep(200);
      return c.text("done");
    });
  const paths = [1, 2].map((n) => `/tmp/moradon-twice-${process.pid}-${n}.sock`);
  const options = { port: 0, signals: false, logRequests: false };
  await using first = await serve(app, { ...options, proxies: 1, requestSeconds: 0.05, shm: paths[0]! });
  await using second = await serve(app, { ...options, proxies: 2, requestSeconds: 5, shm: paths[1]! });
  const get = (server: typeof first, path: string) =>
    fetch(new URL(path, server.url), { headers: { "x-forwarded-for": "1.1.1.1, 2.2.2.2" } });

  expect(await (await get(first, "/ip")).text()).toBe("2.2.2.2");
  expect(await (await get(second, "/ip")).text()).toBe("1.1.1.1");
  expect((await get(first, "/slow")).status).toBe(503);
  expect((await get(second, "/slow")).status).toBe(200);
  const statuses = paths.map(async (path) => {
    using connection = shm(path);
    const request = { method: "GET" as const, target: "/slow", headers: [], body: null, timeoutMs: 5000 };
    return (await connection.send(request)).status;
  });
  expect(await Promise.all(statuses)).toEqual([503, 200]);
});
