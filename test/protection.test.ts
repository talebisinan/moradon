import { describe, expect, spyOn, test } from "bun:test";
import { App, cors, serve, timeout } from "../src/index.ts";
import { deadlines } from "../src/timeout.ts";

const OTHER = "https://evil.example";

describe("requests of other sites", () => {
  const app = new App()
    .get("/", (c) => c.text("read"))
    .post("/", (c) => c.text("changed"))
    .route(
      "/open",
      new App().use(cors({ origin: "*" })).post("/", (c) => c.text("changed")),
    )
    .route(
      "/partner",
      new App().use(cors({ origin: ["https://partner.example"] })).post("/", (c) => c.text("changed")),
    );
  const post = async (path: string, headers: Record<string, string>) =>
    (await app.request(path, { method: "POST", headers })).status;

  test("may read, but not change anything", async () => {
    expect((await app.request("/", { headers: { origin: OTHER } })).status).toBe(200);
    expect(await post("/", { origin: OTHER })).toBe(403);
    expect(await post("/", { origin: "null" })).toBe(403);
    expect(await post("/", { origin: "http://localhost:4000" })).toBe(403);
    expect(await post("/", { "sec-fetch-site": "cross-site" })).toBe(403);
    expect(await post("/", { "sec-fetch-site": "same-site", origin: "https://sub.localhost" })).toBe(403);
  });

  test("are told apart from the site's own and from programs, also behind a proxy", async () => {
    expect(await post("/", {})).toBe(200);
    expect(await post("/", { origin: "http://localhost" })).toBe(200);
    expect(await post("/", { origin: "https://shop.example", "sec-fetch-site": "same-origin" })).toBe(200);
  });

  test("are fine where cors allows them", async () => {
    expect(await post("/open", { origin: OTHER, "sec-fetch-site": "cross-site" })).toBe(200);
    expect(await post("/open", { origin: OTHER, cookie: "session=1" })).toBe(403);
    expect(await post("/partner", { origin: "https://partner.example", cookie: "session=1" })).toBe(200);
    expect(await post("/partner", { origin: OTHER })).toBe(403);
  });
});

test("all replies over HTTP have secure headers, unless a route has set them", async () => {
  const app = new App().get("/", (c) => {
    c.header("referrer-policy", "no-referrer");
    return c.text("");
  });
  const { headers } = await app.request("/");
  expect(headers.get("x-content-type-options")).toBe("nosniff");
  expect(headers.get("referrer-policy")).toBe("no-referrer");
  expect((await app.request("/nothing")).headers.get("x-frame-options")).toBe("SAMEORIGIN");
});

describe("a request that takes too long", () => {
  const errors = () => spyOn(console, "error").mockImplementation(() => {});

  test("is answered, and what it does can stop", async () => {
    using _ = errors();
    const aborted: unknown[] = [];
    const wait = (signal: AbortSignal, ms: number) => {
      signal.addEventListener("abort", () => aborted.push(signal.reason.name));
      return Bun.sleep(ms);
    };
    const app = new App()
      .get("/slow", async (c) => {
        await wait(c.signal, 200);
        return c.text("done");
      })
      .get("/quick", async (c) => {
        await wait(c.signal, 1);
        return c.text("done");
      })
      .use(timeout(5))
      .get("/report", async (c) => {
        await wait(c.signal, 100);
        return c.text("done");
      })
      .route(
        "/strict",
        new App().use(timeout(0.01)).get("/", async (c) => {
          await wait(c.signal, 100);
          return c.text("done");
        }),
      );
    await using server = await serve(app, { port: 0, signals: false, requestSeconds: 0.05 });
    const get = async (path: string) => {
      const start = performance.now();
      const { status } = await fetch(new URL(path, server.url));
      return [status, performance.now() - start < 80];
    };
    expect(await Promise.all(["/slow", "/quick", "/report", "/strict"].map(get))).toEqual([
      [503, true],
      [200, true],
      [200, false],
      [503, true],
    ]);
    expect(aborted).toEqual(["TimeoutError", "TimeoutError"]);
  });

  test("stops when the client has gone", async () => {
    const gone = Promise.withResolvers<void>();
    const app = new App().get("/", async (c) => {
      c.signal.addEventListener("abort", () => gone.resolve());
      await gone.promise;
      return c.text("");
    });
    await using server = await serve(app, { port: 0, signals: false });
    const controller = new AbortController();
    const answer = fetch(server.url, { signal: controller.signal }).catch(() => {});
    await Bun.sleep(30);
    controller.abort();
    await gone.promise;
    await answer;
  });

  test("leaves nothing behind once it is answered", async () => {
    using add = spyOn(deadlines, "add");
    using remove = spyOn(deadlines, "remove");
    const app = new App().get("/", async (c) => c.text("")).get("/now", (c) => c.text(""));
    await app.request("/now");
    expect(add).toHaveBeenCalledTimes(0);
    await app.request("/");
    await Bun.sleep(1);
    expect(add).toHaveBeenCalledTimes(1);
    expect(remove).toHaveBeenCalledTimes(1);
  });
});

describe("the address of a client", () => {
  const addressWith = async (proxies: number, forwardedFor: string) => {
    const app = new App().get("/", (c) => c.text(c.req.ip ?? ""));
    await using server = await serve(app, { port: 0, proxies, logRequests: false });
    return (await fetch(server.url, { headers: { "x-forwarded-for": forwardedFor } })).text();
  };

  test("is what the proxies say, without what the client made up", async () => {
    expect(await addressWith(1, "6.6.6.6, 192.0.2.1")).toBe("192.0.2.1");
    expect(await addressWith(2, "6.6.6.6, 192.0.2.1, 10.0.0.1")).toBe("192.0.2.1");
  });

  test("isn't what a client says without a proxy", async () => {
    using _ = spyOn(console, "warn").mockImplementation(() => {});
    expect(await addressWith(0, "6.6.6.6")).toMatch(/127\.0\.0\.1|::1/);
  });
});
