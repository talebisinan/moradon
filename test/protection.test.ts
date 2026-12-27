import { describe, expect, spyOn, test } from "bun:test";
import { App, cors, type Hits, type RateLimitStore, rateLimit, serve, timeout } from "../src/index.ts";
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

  test("are told apart by the host that a trusted proxy was asked for", async () => {
    const shop = new App().post("/", (c) => c.text("changed"));
    const statusWith = async (proxies: number, headers: Record<string, string>) => {
      await using server = await serve(shop, { port: 0, proxies, logRequests: false });
      return (await fetch(server.url, { method: "POST", headers })).status;
    };
    const own = { origin: "https://shop.example", "x-forwarded-host": "shop.example" };
    expect(await statusWith(1, own)).toBe(200);
    expect(await statusWith(0, own)).toBe(403);
    expect(await statusWith(1, { ...own, origin: OTHER })).toBe(403);
    expect(await statusWith(1, { ...own, "sec-fetch-site": "cross-site" })).toBe(403);
  });

  test("are fine where cors allows them", async () => {
    expect(await post("/open", { origin: OTHER, "sec-fetch-site": "cross-site" })).toBe(200);
    expect(await post("/open", { origin: OTHER, cookie: "session=1" })).toBe(403);
    expect(await post("/partner", { origin: "https://partner.example", cookie: "session=1" })).toBe(200);
    expect(await post("/partner", { origin: OTHER })).toBe(403);
  });
});

describe("a client that has used up its limit", () => {
  const createStore = () => {
    const counts = new Map<string, number>();
    const hit = (name: string, _: string, windowMs: number): Hits => {
      const count = (counts.get(name) ?? 0) + 1;
      counts.set(name, count);
      return { count, endsAt: Date.now() + windowMs };
    };
    return { counts, store: { isShared: true, hit } satisfies RateLimitStore };
  };
  const statuses = async (app: { request: App["request"] }, path: string, times: number) => {
    const all: number[] = [];
    for (let i = 0; i < times; i++) all.push((await app.request(path)).status);
    return all;
  };

  test("isn't counted any more until the window ends", async () => {
    const { counts, store } = createStore();
    const limit = rateLimit({ name: "refused", limit: 2, windowSeconds: 0.05, key: () => "me", store });
    const app = new App().use(limit).get("/", (c) => c.text(""));
    expect(await statuses(app, "/", 6)).toEqual([200, 200, 429, 429, 429, 429]);
    expect(counts.get("refused")).toBe(3);
    await Bun.sleep(60);
    counts.clear();
    expect(await statuses(app, "/", 1)).toEqual([200]);
  });

  test("is counted on for a higher limit with the same name", async () => {
    const { counts, store } = createStore();
    const limit = (limit: number) =>
      rateLimit({ name: "two", limit, windowSeconds: 60, key: () => "me", store });
    const app = new App()
      .route(
        "/low",
        new App().use(limit(1)).get("/", (c) => c.text("")),
      )
      .route(
        "/high",
        new App().use(limit(4)).get("/", (c) => c.text("")),
      );
    expect(await statuses(app, "/low", 8)).toEqual([200, 429, 429, 429, 429, 429, 429, 429]);
    expect(counts.get("two")).toBe(4);
    expect(await statuses(app, "/high", 3)).toEqual([429, 429, 429]);
    expect(counts.get("two")).toBe(5);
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
