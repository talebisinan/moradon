import { describe, expect, spyOn, test } from "bun:test";
import * as v from "valibot";
import { z } from "zod";
import { App, cors, HttpError, type Middleware } from "../src/index.ts";

const mark =
  (log: string[], name: string): Middleware =>
  async (_, next) => {
    log.push(`${name} in`);
    await next();
    log.push(`${name} out`);
  };

const json = (value: unknown): RequestInit => ({
  method: "POST",
  body: JSON.stringify(value),
  headers: { "content-type": "application/json" },
});

describe("middleware", () => {
  test("runs around the routes after it, from the outside in", async () => {
    const log: string[] = [];
    const inner = new App().use(mark(log, "inner")).get("/x", (c) => c.text("x"));
    const app = new App()
      .get("/before", (c) => c.text("before"))
      .use(mark(log, "outer"))
      .route("/inner", inner);
    await app.request("/before");
    expect(log).toEqual([]);
    await app.request("/inner/x");
    expect(log).toEqual(["outer in", "inner in", "inner out", "outer out"]);
  });

  test("runs for paths without a route, with that of the app they belong to", async () => {
    const log: string[] = [];
    const app = new App().use(mark(log, "outer")).route("/api", new App().use(mark(log, "api")));
    expect((await app.request("/api/nothing")).status).toBe(404);
    expect(log).toEqual(["outer in", "api in", "api out", "outer out"]);
    log.length = 0;
    expect((await app.request("/other")).status).toBe(404);
    expect(log).toEqual(["outer in", "outer out"]);
  });

  test("sees a reply where the handler threw", async () => {
    let seen = 0;
    const app = new App()
      .use(async (_, next) => {
        seen = (await next()).status;
      })
      .get("/", (): never => {
        throw new HttpError(418, "teapot");
      });
    expect((await app.request("/")).status).toBe(418);
    expect(seen).toBe(418);
  });

  test("fails if it neither answers nor goes on, or goes on twice", async () => {
    const errors = spyOn(console, "error").mockImplementation(() => {});
    const silent = new App().use(() => {}).get("/", (c) => c.text(""));
    const eager = new App()
      .use(async (_, next) => {
        await next();
        await next();
      })
      .get("/", (c) => c.text(""));
    expect((await silent.request("/")).status).toBe(500);
    expect((await eager.request("/")).status).toBe(500);
    expect(errors.mock.calls.map(([line]) => JSON.parse(line).error.message)).toEqual([
      "middleware has to return a reply or call next()",
      "middleware called next() twice",
    ]);
    errors.mockRestore();
  });
});

describe("errors", () => {
  class NotMine extends Error {}

  test("go from the innermost app outwards until one answers", async () => {
    const inner = new App()
      .onError((error, c) => {
        if (error instanceof RangeError) return c.text("inner", 400);
      })
      .get("/range", (): never => {
        throw new RangeError();
      })
      .get("/other", async (): Promise<never> => {
        throw new NotMine();
      });
    const app = new App()
      .route("/inner", inner)
      .onError((error, c) => (error instanceof NotMine ? c.text("outer", 409) : undefined));
    expect(await (await app.request("/inner/range")).text()).toBe("inner");
    expect(await (await app.request("/inner/other")).text()).toBe("outer");
  });

  test("of an outer app's middleware don't go to an inner app", async () => {
    const inner = new App().onError((_, c) => c.text("inner", 400)).get("/", (c) => c.text(""));
    const app = new App()
      .onError((_, c) => c.text("outer", 409))
      .use((): never => {
        throw new NotMine();
      })
      .route("/inner", inner);
    expect(await (await app.request("/inner")).text()).toBe("outer");
  });

  test("a wrong method names the right ones", async () => {
    const app = new App().get("/x", (c) => c.text("")).put("/:y", (c) => c.text(""));
    const response = await app.request("/x", { method: "DELETE" });
    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("GET, PUT");
  });

  test("notFound answers for its own app", async () => {
    const api = new App().notFound((c) => c.json({ error: "no such endpoint" }, 404));
    const app = new App().route("/api", api).notFound((c) => c.html("<h1>lost</h1>", 404));
    expect(await (await app.request("/api/x")).json()).toEqual({ error: "no such endpoint" });
    expect(await (await app.request("/x")).text()).toBe("<h1>lost</h1>");
  });
});

describe("inputs", () => {
  const app = new App()
    .post("/zod", { json: z.object({ list: z.array(z.object({ n: z.number() })) }) }, (c) =>
      c.json(c.req.valid("json").list.length),
    )
    .post("/valibot", { json: v.object({ name: v.pipe(v.string(), v.toUpperCase()) }) }, (c) =>
      c.text(c.req.valid("json").name),
    )
    .get("/param/:id", { param: z.object({ id: z.coerce.number() }) }, (c) =>
      c.json(c.req.valid("param").id + 1),
    )
    .get("/tags", { query: z.object({ tag: z.array(z.string()) }) }, (c) => c.json(c.req.valid("query").tag));

  test("say where they are wrong", async () => {
    const response = await app.request("/zod", json({ list: [{ n: 1 }, { n: "2" }] }));
    expect(response.status).toBe(400);
    expect((await response.json()) as unknown).toMatchObject({ issues: [{ path: "list.1.n" }] });
  });

  test("work with any library of the standard, and are what the schema made", async () => {
    expect(await (await app.request("/valibot", json({ name: "ada" }))).text()).toBe("ADA");
    expect(await (await app.request("/param/41")).json()).toBe(42);
    expect(await (await app.request("/tags?tag=a&tag=b")).json()).toEqual(["a", "b"]);
  });

  test("need the type and the syntax of JSON", async () => {
    expect((await app.request("/zod", { method: "POST", body: '{"list":[]}' })).status).toBe(415);
    const broken = { ...json(0), body: "{" };
    expect((await app.request("/zod", broken)).status).toBe(400);
  });

  test("a badly encoded path is the client's fault", async () => {
    expect((await app.request("/param/%ff")).status).toBe(400);
  });

  test("the body can be read again", async () => {
    const app = new App().post("/", async (c) => c.json([await c.req.text(), await c.req.json()]));
    expect(await (await app.request("/", json(1))).json()).toEqual(["1", 1]);
  });
});

describe("replies", () => {
  test("keep headers and cookies that were set before", async () => {
    const app = new App().get("/", (c) => {
      c.header("set-cookie", "a=1", { append: true });
      c.header("set-cookie", "b=2", { append: true });
      return c.redirect("/next", 303);
    });
    const response = await app.request("/");
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/next");
    expect(response.headers.getSetCookie()).toEqual(["a=1", "b=2"]);
  });

  test("don't share headers between requests", async () => {
    const app = new App().get("/", (c) => {
      const reply = c.text("");
      if (c.req.query("mark")) reply.headers.set("x-mark", "1");
      return reply;
    });
    await app.request("/?mark=1");
    expect((await app.request("/")).headers.has("x-mark")).toBe(false);
  });

  test("with an invalid type fail in the handler, also after a header was set", async () => {
    const errors: unknown[] = [];
    const app = new App()
      .onError((error, c) => {
        errors.push(error);
        return c.text("handled", 418);
      })
      .get("/:name", (c) => {
        c.header("x-a", "1");
        if (c.req.query("own")) c.header("content-type", "text/own");
        return c.body(new Uint8Array(), 200, `text/${c.req.param("name")}`);
      });
    for (const name of ["a%0Ab", "%E2%82%AC"]) {
      const response = await app.request(`/${name}`);
      expect(response.status).toBe(418);
      expect(response.headers.get("x-a")).toBe("1");
      // A type that isn't used may be anything.
      expect((await app.request(`/${name}?own=1`)).headers.get("content-type")).toBe("text/own");
    }
    expect(errors).toHaveLength(2);
  });

  test("keep many headers, however often and in whatever case they are set", async () => {
    const app = new App().get("/", (c) => {
      for (let i = 0; i < 10; i++) c.header(`X-H-${i}`, "first");
      const early = c.text("early");
      for (let i = 0; i < 10; i++) c.header(`x-h-${i}`, `${i}`);
      c.header("content-type", "text/own");
      const late = c.text("late");
      late.headers.set("x-early", early.headers.get("x-h-9")!);
      return late;
    });
    const { headers } = await app.request("/");
    for (let i = 0; i < 10; i++) expect(headers.get(`x-h-${i}`)).toBe(`${i}`);
    expect(headers.get("x-early")).toBe("first");
    expect(headers.get("content-type")).toBe("text/own");
  });

  test("to a checked body come as a promise from a direct call", async () => {
    const app = new App().post("/", { json: z.number() }, (c) => c.json(c.req.valid("json")));
    const response = app.fetch(new Request("http://localhost/", json(1)));
    expect(response).toBeInstanceOf(Promise);
    expect(await (await response).json()).toBe(1);
  });

  test("read a query key that isn't a string as the parsed query does", async () => {
    const app = new App().get("/", (c) =>
      c.json([c.req.query(undefined as never) ?? null, c.req.query(1 as never) ?? null]),
    );
    for (const [path, values] of [
      ["/", [null, null]],
      ["/?1=a", [null, "a"]],
      ["/?x=1", [null, null]],
    ] as const) {
      const response = await app.request(path);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual(values);
    }
  });
});

describe("App", () => {
  test("can't be changed once it is mounted or serves", async () => {
    const inner = new App();
    const app = new App().route("/a", inner);
    expect(() => inner.get("/", (c) => c.text(""))).toThrow("mounted");
    await app.request("/");
    expect(() => app.get("/", (c) => c.text(""))).toThrow("already serves");
  });

  test("finds duplicate routes across mounted apps", async () => {
    const app = new App()
      .get("/a/:x", (c) => c.text(""))
      .route(
        "/a",
        new App().get("/:y", (c) => c.text("")),
      );
    await expect(app.request("/")).rejects.toThrow("already is a route");
  });
});

describe("cors", () => {
  const app = new App()
    .use(cors({ origin: ["https://a.example"], credentials: true }))
    .use((c) => c.json({ error: "sign in" }, 401))
    .post("/x", (c) => c.text(""));

  test("answers a preflight before anything refuses it", async () => {
    const headers = {
      origin: "https://a.example",
      "access-control-request-method": "POST",
      "access-control-request-headers": "x-token",
    };
    const response = await app.request("/x", { method: "OPTIONS", headers });
    expect(response.status).toBe(204);
    expect(response.headers.get("access-control-allow-origin")).toBe("https://a.example");
    expect(response.headers.get("access-control-allow-headers")).toBe("x-token");
    expect(response.headers.get("vary")).toBe("origin");
  });

  test("lets only listed sites read replies", async () => {
    const from = (origin: string) => app.request("/x", { method: "POST", headers: { origin } });
    expect((await from("https://a.example")).headers.get("access-control-allow-origin")).toBe(
      "https://a.example",
    );
    expect((await from("https://b.example")).headers.has("access-control-allow-origin")).toBe(false);
  });

  test("refuses credentials for every site", () => {
    expect(() => cors({ origin: "*", credentials: true })).toThrow(TypeError);
  });
});
