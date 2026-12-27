import { afterAll, beforeAll, describe, expect, setSystemTime, test } from "bun:test";
import {
  App,
  Database,
  MemorySessions,
  type SessionStore,
  SignedCookie,
  SqlRateLimits,
  SqlSessions,
  session,
} from "../src/index.ts";

/** Such as `postgres://user@localhost/test`. Without it, PostgreSQL isn't tested. */
const POSTGRES_URL = process.env.TEST_POSTGRES_URL;

const sqlite = new Database("sqlite://:memory:");
const postgres = POSTGRES_URL ? new Database(POSTGRES_URL) : undefined;
afterAll(async () => {
  if (!postgres) return;
  await postgres.sql`DROP TABLE IF EXISTS moradon_sessions`;
  await postgres.stop();
});

const STORES: Record<string, () => SessionStore> = {
  memory: () => new MemorySessions(),
  SQLite: () => new SqlSessions(sqlite),
  "SQLite with a cache": () => new SqlSessions(sqlite, { cacheSeconds: 60 }),
  ...(postgres && {
    PostgreSQL: () => new SqlSessions(postgres),
    "PostgreSQL with a cache": () => new SqlSessions(postgres, { cacheSeconds: 60 }),
  }),
};

const createApp = (store: SessionStore, options = {}) =>
  new App()
    .use(session<{ user: string; visits: number }>({ store, maxAge: 100, ...options }))
    .get("/me", (c) => c.json(c.get("session").data ?? null))
    .post("/login", (c) => {
      c.get("session").start({ user: "ada", visits: 0 });
      return c.text("");
    })
    .post("/visit", (c) => {
      const { data } = c.get("session");
      if (data) c.get("session").update({ ...data, visits: data.visits + 1 });
      return c.text("");
    })
    .post("/visit-slowly", async (c) => {
      c.get("session").update((data) => ({ ...data, visits: data.visits + 1 }));
      await Bun.sleep(10);
      return c.text("");
    })
    .post("/logout", (c) => {
      c.get("session").end();
      return c.text("");
    });

const cookieOf = (response: Response) => response.headers.get("set-cookie")?.split(";")[0] ?? "";

describe.each(Object.keys(STORES))("sessions in %s", (name) => {
  const app = createApp(STORES[name]!());
  const send = (path: string, cookie: string, method = "POST") =>
    app.request(path, { method, headers: { cookie } });
  const me = async (cookie: string) => (await send("/me", cookie, "GET")).json() as Promise<unknown>;

  test("last from login to logout", async () => {
    const login = await send("/login", "");
    expect(login.headers.get("set-cookie")).toMatch(
      /^__Host-session=[\w-]{43}; Path=\/; Max-Age=100; Secure; HttpOnly; SameSite=Lax$/,
    );
    const cookie = cookieOf(login);
    expect(await me(cookie)).toEqual({ user: "ada", visits: 0 });
    await send("/visit", cookie);
    expect(await me(cookie)).toEqual({ user: "ada", visits: 1 });
    expect((await send("/logout", cookie)).headers.get("set-cookie")).toContain("Max-Age=0");
    expect(await me(cookie)).toBeNull();
  });

  test("keep the changes of requests at the same time", async () => {
    const cookie = cookieOf(await send("/login", ""));
    await Promise.all(Array.from({ length: 8 }, () => send("/visit-slowly", cookie)));
    expect(await me(cookie)).toEqual({ user: "ada", visits: 8 });
    // One that ended in the meantime stays so.
    const slow = send("/visit-slowly", cookie);
    await send("/logout", cookie);
    await slow;
    expect(await me(cookie)).toBeNull();
  });

  test("get a new id at login, so that a planted one is worth nothing", async () => {
    const planted = cookieOf(await send("/login", ""));
    const own = cookieOf(await send("/login", planted));
    expect(own).not.toBe(planted);
    expect(await me(planted)).toBeNull();
    expect(await me("__Host-session=made-up")).toBeNull();
  });

  test("expire, unless they are used", async () => {
    try {
      const start = Date.now();
      const cookie = cookieOf(await send("/login", ""));
      setSystemTime(start + 40_000);
      expect(cookieOf(await send("/me", cookie, "GET"))).toBe("");
      setSystemTime(start + 60_000);
      expect(cookieOf(await send("/me", cookie, "GET"))).toBe(cookie);
      setSystemTime(start + 150_000);
      expect(await me(cookie)).toEqual({ user: "ada", visits: 0 });
      setSystemTime(start + 400_000);
      expect(await me(cookie)).toBeNull();
    } finally {
      setSystemTime();
    }
  });
});

test("a cache spares the database, but gives each request data of its own", async () => {
  await using database = new Database("sqlite://:memory:");
  const store = new SqlSessions(database, { cacheSeconds: 60 });
  await store.create("key", { data: { visits: 0 }, expiresAt: Date.now() + 10_000 });
  const first = (await store.get("key"))!.data as { visits: number };
  first.visits = 99;
  await database.sql`UPDATE moradon_sessions SET data = '{"visits":5}'`;
  expect((await store.get("key"))!.data).toEqual({ visits: 0 });
  await database.transaction(async () => {
    expect((await store.get("key"))!.data).toEqual({ visits: 5 });
  });
  const undone = database.transaction(async () => {
    await store.delete("key");
    throw new Error("no");
  });
  await expect(undone).rejects.toThrow("no");
  expect(await store.get("key")).toBeDefined();
  await store.delete("key");
  expect(await store.get("key")).toBeUndefined();
});

test("a visitor without a session gets no cookie", async () => {
  const response = await createApp(new MemorySessions()).request("/me");
  expect(response.headers.has("set-cookie")).toBe(false);
});

describe("cookies", () => {
  const secret = "s".repeat(32);

  test("are set, read and deleted", async () => {
    const app = new App()
      .get("/set", (c) => {
        c.setCookie("theme", "dark; ü", { httpOnly: false, sameSite: "strict" });
        return c.text("");
      })
      .get("/delete", (c) => {
        c.deleteCookie("theme");
        return c.text("");
      })
      .get("/read", (c) => c.json([c.req.cookie("theme"), c.req.cookie("other") ?? null]));
    const set = await app.request("/set");
    expect(set.headers.get("set-cookie")).not.toContain("HttpOnly");
    const read = await app.request("/read", { headers: { cookie: cookieOf(set) } });
    expect((await read.json()) as unknown).toEqual(["dark; ü", null]);
    expect((await app.request("/delete")).headers.get("set-cookie")).toContain("Max-Age=0");
  });

  test("with a signature can't be changed or renamed, and outlive a change of the secret", async () => {
    const appWith = (secrets: string[], name = "cart") => {
      const cookie = new SignedCookie(name, { secret: secrets });
      return new App()
        .get("/set", (c) => {
          cookie.set(c, "a.b");
          return c.text("");
        })
        .get("/get", (c) => c.json(cookie.get(c) ?? null));
    };
    const signed = cookieOf(await appWith([secret]).request("/set"));
    const read = async (app: ReturnType<typeof appWith>, cookie: string) =>
      (await app.request("/get", { headers: { cookie } })).json() as Promise<unknown>;
    expect(await read(appWith([secret]), signed)).toBe("a.b");
    expect(await read(appWith(["n".repeat(32), secret]), signed)).toBe("a.b");
    expect(await read(appWith(["n".repeat(32)]), signed)).toBeNull();
    expect(await read(appWith([secret]), signed.replace("a.b", "a.c"))).toBeNull();
    expect(await read(appWith([secret], "role"), signed.replace("cart", "role"))).toBeNull();
    expect(() => new SignedCookie("a", { secret: "short" })).toThrow("32 characters");
  });
});

const DATABASES: Record<string, string> = {
  SQLite: "sqlite://:memory:",
  ...(POSTGRES_URL && { PostgreSQL: POSTGRES_URL }),
};

describe.each(Object.keys(DATABASES))("tables with rows that expire, in %s", (name) => {
  const database = new Database(DATABASES[name]!);
  const drop = async () => {
    await database.sql`DROP TABLE IF EXISTS moradon_sessions`;
    await database.sql`DROP TABLE IF EXISTS moradon_rate_limits`;
  };
  beforeAll(drop);
  afterAll(async () => {
    await drop();
    await database.stop();
  });
  const indexes = async () => {
    const rows =
      database.adapter === "postgres"
        ? await database.sql`SELECT indexname AS name FROM pg_indexes WHERE indexname LIKE ${"%_expires_at"}`
        : await database.sql`SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE ${"%_expires_at"}`;
    return rows.map((row: { name: string }) => row.name).sort();
  };
  const BOTH = ["moradon_rate_limits_expires_at", "moradon_sessions_expires_at"];
  const useBoth = () =>
    Promise.all([
      new SqlSessions(database).get("key"),
      new SqlSessions(database).get("key"),
      new SqlRateLimits(database).hit("name", "key", 1000),
    ]);

  test("get an index on when they do", async () => {
    await drop();
    await useBoth();
    expect(await indexes()).toEqual(BOTH);
  });

  test("get one also if they were made without", async () => {
    await drop();
    await database.sql.unsafe(
      "CREATE TABLE moradon_sessions (id TEXT PRIMARY KEY, data TEXT NOT NULL, expires_at BIGINT NOT NULL)",
    );
    await database.sql.unsafe(
      "CREATE TABLE moradon_rate_limits (id TEXT PRIMARY KEY, count BIGINT NOT NULL, expires_at BIGINT NOT NULL)",
    );
    expect(await indexes()).toEqual([]);
    await useBoth();
    expect(await indexes()).toEqual(BOTH);
  });
});

test.if(postgres !== undefined)(
  "using a table in a transaction doesn't keep others from writing",
  async () => {
    const session = { data: null, expiresAt: Date.now() + 1000 };
    await new SqlSessions(postgres!).create("first", session);
    const { promise: held, resolve: release } = Promise.withResolvers<void>();
    const { promise: entered, resolve: enter } = Promise.withResolvers<void>();
    const transaction = postgres!.transaction(async () => {
      await new SqlSessions(postgres!).get("first");
      enter();
      await held;
    });
    await entered;
    await new SqlSessions(postgres!).create("second", session);
    release();
    await transaction;
    await postgres!.sql`DELETE FROM moradon_sessions WHERE id IN ('first', 'second')`;
  },
);
