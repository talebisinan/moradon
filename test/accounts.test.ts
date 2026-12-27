import { afterAll, afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nameDevice } from "../src/accounts/device-name.ts";
import { client, http } from "../src/client.ts";
import { Accounts, type AccountsOptions, App, Database, type Mail, serve } from "../src/index.ts";
import { networkOf } from "../src/network.ts";
import { MemoryRateLimits } from "../src/rate-limit-store.ts";

const POSTGRES_URL = process.env.TEST_POSTGRES_URL;
const TABLES = [
  "moradon_account_links",
  "moradon_account_sessions",
  "moradon_accounts",
  "moradon_migrations",
];

const folder = mkdtempSync(join(tmpdir(), "moradon-test-"));
afterAll(() => rmSync(folder, { recursive: true }));
let count = 0;

const URLS: Record<string, () => string> = {
  SQLite: () => `sqlite://${join(folder, `${++count}.db`)}`,
  "SQLite with a cache": () => `sqlite://${join(folder, `${++count}.db`)}`,
  ...(POSTGRES_URL && { PostgreSQL: () => POSTGRES_URL }),
};

const ADA = "ada@example.com";
const PASSWORD = "correct horse battery";
const OTHER_PASSWORD = "staple the horse again";
const FIREFOX = "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0";

/** A browser, which keeps its cookies. */
class Visitor {
  readonly cookies = new Map<string, string>();
  constructor(readonly app: Pick<App<any, any, any>, "request">) {}

  async send(method: string, path: string, json?: unknown, headers: Record<string, string> = {}) {
    const response = await this.app.request(`/api/account${path}`, {
      method,
      headers: {
        "content-type": "application/json",
        "user-agent": FIREFOX,
        cookie: [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; "),
        ...headers,
      },
      ...(json !== undefined && { body: JSON.stringify(json) }),
    });
    for (const line of response.headers.getSetCookie()) {
      const { name, value, maxAge } = Bun.Cookie.parse(line);
      if (maxAge === 0) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    const text = await response.text();
    return {
      status: response.status,
      headers: response.headers,
      body: text === "" ? null : JSON.parse(text),
    };
  }

  post = (path: string, json: unknown = {}) => this.send("POST", path, json);
  logIn = (password = PASSWORD, email = ADA) => this.post("/login", { email, password });
  isLoggedIn = async () => (await this.send("GET", "")).status === 200;
}

describe.each(Object.keys(URLS))("accounts in %s", (kind) => {
  let database: Database;
  let accounts: Accounts;
  let app: App<any, any, any>;
  let mails: Mail[];

  const start = (options: Partial<AccountsOptions> = {}) => {
    mails = [];
    accounts = new Accounts({
      database,
      mailer: { send: async (mail) => void mails.push(mail) },
      origin: "https://notes.example",
      rateLimits: new MemoryRateLimits(),
      cacheSeconds: kind.endsWith("cache") ? 60 : 0,
      ...options,
    });
    app = new App().with(database).route("/api/account", accounts.routes) as never;
  };
  const visitor = () => new Visitor(app);
  /** The mails that were sent since the last time. */
  const inbox = async () => {
    await accounts.stop();
    return mails.splice(0);
  };
  const tokenIn = (mail: Mail | undefined) => /#([\w-]{43})/.exec(mail?.text ?? "")![1]!;
  const logIn = async (password = PASSWORD) => {
    const someone = visitor();
    expect((await someone.logIn(password)).status).toBe(200);
    return someone;
  };

  beforeEach(async () => {
    database = new Database(URLS[kind]!());
    if (kind === "PostgreSQL") {
      await using cleaner = new Database(POSTGRES_URL!);
      await cleaner.sql.unsafe(`DROP TABLE IF EXISTS ${TABLES.join(", ")}`);
    }
    start();
  });
  afterEach(async () => {
    await accounts.stop();
    await database.stop();
  });

  test("start with a link to choose a password, and log in from then on", async () => {
    const ada = visitor();
    expect((await ada.post("/sign-up", { email: " Ada@Example.com " })).status).toBe(202);
    const [mail, ...rest] = await inbox();
    expect(rest).toEqual([]);
    expect(mail!.to).toBe(ADA);
    expect(mail!.subject).toBe("Finish signing up to notes.example");
    expect(mail!.text).toContain("https://notes.example/set-password#");
    expect(await ada.isLoggedIn()).toBe(false);

    const token = tokenIn(mail);
    const { status, body, headers } = await ada.post("/set-password", { token, newPassword: PASSWORD });
    expect(status).toBe(200);
    expect(body).toEqual({ id: body.id, email: ADA, createdAt: body.createdAt });
    expect(headers.get("cache-control")).toBe("no-store");
    const cookie = headers.get("set-cookie")!;
    expect(cookie).toStartWith("__Host-login=");
    for (const part of ["Secure", "HttpOnly", "SameSite=Lax", "Path=/"]) expect(cookie).toContain(part);
    expect((await ada.send("GET", "")).body).toEqual(body);

    expect((await ada.post("/logout")).status).toBe(204);
    expect(ada.cookies.size).toBe(0);
    expect(await ada.isLoggedIn()).toBe(false);
    expect((await ada.logIn(PASSWORD, "ADA@example.com")).body).toEqual(body);
    expect(await ada.isLoggedIn()).toBe(true);
  });

  test("don't give away who has one", async () => {
    await accounts.create(ADA, PASSWORD);
    for (const path of ["/sign-up", "/forgot-password"]) {
      const known = await visitor().post(path, { email: ADA });
      const unknown = await visitor().post(path, { email: "bob@example.com" });
      expect([known.status, known.body]).toEqual([unknown.status, unknown.body]);
    }
    const subjects = (await inbox()).map(({ to, subject }) => `${to}: ${subject}`);
    expect(subjects.sort()).toEqual([
      `${ADA}: Choose a new password for notes.example`,
      `${ADA}: Choose a new password for notes.example`,
      "bob@example.com: Finish signing up to notes.example",
    ]);
    const wrong = await visitor().logIn("not the password");
    const unknown = await visitor().logIn(PASSWORD, "bob@example.com");
    expect(wrong.status).toBe(401);
    expect([unknown.status, unknown.body]).toEqual([wrong.status, wrong.body]);
  });

  test("answer as slowly for an address without one", async () => {
    await accounts.create(ADA, PASSWORD);
    await visitor().logIn("warm up", "x@example.com");
    const time = async (email: string) => {
      const times: number[] = [];
      for (let i = 0; i < 5; i++) {
        const start = performance.now();
        await visitor().logIn("not the password", email);
        times.push(performance.now() - start);
      }
      return Math.min(...times);
    };
    const [known, unknown] = [await time(ADA), await time("bob@example.com")];
    expect(unknown).toBeGreaterThan(known * 0.5);
    expect(unknown).toBeLessThan(known * 2);
  });

  test("get a new password by a link, which ends all logins and works once", async () => {
    await accounts.create(ADA, PASSWORD);
    const thief = await logIn();
    const ada = visitor();
    await ada.post("/forgot-password", { email: ADA });
    await ada.post("/forgot-password", { email: ADA });
    const tokens = (await inbox()).map(tokenIn);
    expect(tokens).toHaveLength(2);

    const newPassword = OTHER_PASSWORD;
    expect((await ada.post("/set-password", { token: tokens[0], newPassword: "short" })).status).toBe(422);
    expect((await ada.post("/set-password", { token: tokens[0], newPassword })).status).toBe(200);
    expect(await ada.isLoggedIn()).toBe(true);
    expect(await thief.isLoggedIn()).toBe(false);
    expect((await thief.logIn()).status).toBe(401);
    expect((await inbox()).map(({ subject }) => subject)).toEqual([
      "Your password at notes.example was changed",
    ]);
    for (const token of tokens) {
      expect((await ada.post("/set-password", { token, newPassword: PASSWORD })).status).toBe(410);
    }
    expect((await visitor().logIn(OTHER_PASSWORD)).status).toBe(200);
  });

  test("take a link once even if it is opened many times at the same moment", async () => {
    await visitor().post("/sign-up", { email: ADA });
    await visitor().post("/sign-up", { email: ADA });
    const [first, second] = (await inbox()).map(tokenIn);
    const results = await Promise.all(
      [first, first, first, second, second].map((token) =>
        visitor().post("/set-password", { token, newPassword: PASSWORD }),
      ),
    );
    const statuses = results.map(({ status }) => status);
    // The second link may still come through, if it is taken before the first one ends it.
    expect(statuses.filter((status) => status === 200).length).toBeWithin(1, 3);
    expect(statuses.filter((status) => status === 410).length).toBeGreaterThanOrEqual(3);
    expect((await visitor().logIn()).status).toBe(200);
  });

  test("don't take old links, or those for something else", async () => {
    const user = (await accounts.create(ADA, PASSWORD))!;
    const ada = await logIn();
    await ada.post("/forgot-password", { email: ADA });
    await ada.post("/email", { email: "new@example.com", password: PASSWORD });
    const sent = await inbox();
    const reset = tokenIn(sent.find(({ to }) => to === ADA));
    const confirm = tokenIn(sent.find(({ to }) => to === "new@example.com"));
    const newPassword = OTHER_PASSWORD;
    expect((await ada.post("/set-password", { token: confirm, newPassword })).status).toBe(410);
    expect((await ada.post("/confirm-email", { token: reset })).status).toBe(410);
    // The hash is what the database has.
    const hash = new Bun.CryptoHasher("sha256").update(reset).digest("base64url");
    expect((await ada.post("/set-password", { token: hash, newPassword })).status).toBe(410);
    await database.sql`UPDATE moradon_account_links SET expires_at = ${Date.now() - 1}`;
    expect((await ada.post("/set-password", { token: reset, newPassword })).status).toBe(410);
    expect((await ada.post("/confirm-email", { token: confirm })).status).toBe(410);
    expect(await accounts.find({ id: user.id })).toEqual(user);
  });

  test("list the devices, and sign them out", async () => {
    await accounts.create(ADA, PASSWORD);
    const [laptop, phone, tablet] = [await logIn(), await logIn(), await logIn()];
    const { body: devices } = await laptop.send("GET", "/devices");
    expect(devices).toHaveLength(3);
    expect(devices.filter((device: any) => device.isThisOne)).toHaveLength(1);
    expect(devices[0].name).toBe("Firefox on Linux");
    // It isn't what the cookie has, so it's of no use to whoever sees the list.
    expect([...laptop.cookies.values()]).not.toContain(devices.find((d: any) => d.isThisOne).id);

    const { body: seenByPhone } = await phone.send("GET", "/devices");
    const phoneId = seenByPhone.find((device: any) => device.isThisOne).id;
    await accounts.create("eve@example.com", PASSWORD);
    const eve = visitor();
    await eve.logIn(PASSWORD, "eve@example.com");
    expect((await eve.send("DELETE", `/devices/${phoneId}`)).status).toBe(404);
    expect(await phone.isLoggedIn()).toBe(true);

    expect((await laptop.send("DELETE", `/devices/${phoneId}`)).status).toBe(204);
    expect(await phone.isLoggedIn()).toBe(false);
    expect(await tablet.isLoggedIn()).toBe(true);
    expect((await laptop.post("/sign-out-others")).status).toBe(204);
    expect(await tablet.isLoggedIn()).toBe(false);
    expect(await laptop.isLoggedIn()).toBe(true);
    expect(await eve.isLoggedIn()).toBe(true);
  });

  test("change the password only for who knows the old one, and end the other logins", async () => {
    await accounts.create(ADA, PASSWORD);
    const [ada, other] = [await logIn(), await logIn()];
    await visitor().post("/forgot-password", { email: ADA });
    const token = tokenIn((await inbox())[0]);
    const change = (password: string, newPassword: string) =>
      ada.post("/password", { password, newPassword });
    expect((await change("not the password", OTHER_PASSWORD)).status).toBe(403);
    expect((await change(PASSWORD, "short")).status).toBe(422);
    expect((await change(PASSWORD, OTHER_PASSWORD)).status).toBe(204);
    expect(await ada.isLoggedIn()).toBe(true);
    expect(await other.isLoggedIn()).toBe(false);
    expect((await other.logIn()).status).toBe(401);
    expect((await other.post("/set-password", { token, newPassword: PASSWORD })).status).toBe(410);
    expect((await inbox()).map(({ to }) => to)).toEqual([ADA]);
  });

  test("don't let in who had the old password while it was being changed", async () => {
    await accounts.create(ADA, PASSWORD);
    const ada = await logIn();
    const others = Array.from({ length: 6 }, visitor);
    await Promise.all([
      ada.post("/password", { password: PASSWORD, newPassword: OTHER_PASSWORD }),
      ...others.map((other) => other.logIn()),
    ]);
    const isIn = await Promise.all(others.map((other) => other.isLoggedIn()));
    expect(isIn).toEqual(others.map(() => false));
    expect(await ada.isLoggedIn()).toBe(true);
  });

  test("change the email address once the new one is confirmed", async () => {
    await accounts.create(ADA, PASSWORD);
    await accounts.create("bob@example.com", PASSWORD);
    const ada = await logIn();
    const change = (email: string, password = PASSWORD) => ada.post("/email", { email, password });
    expect((await change("new@example.com", "not the password")).status).toBe(403);
    expect((await change("bob@example.com")).status).toBe(202);
    expect(await inbox()).toEqual([]);
    expect((await change("New@example.com")).status).toBe(202);
    const token = tokenIn((await inbox())[0]);
    await visitor().post("/forgot-password", { email: ADA });
    const oldReset = tokenIn((await inbox())[0]);
    expect((await ada.send("GET", "")).body.email).toBe(ADA);

    expect((await visitor().post("/confirm-email", { token })).status).toBe(204);
    expect((await ada.send("GET", "")).body.email).toBe("new@example.com");
    expect((await inbox()).map(({ to }) => to)).toEqual([ADA]);
    expect((await visitor().logIn()).status).toBe(401);
    expect((await visitor().logIn(PASSWORD, "new@example.com")).status).toBe(200);
    const reset = await visitor().post("/set-password", { token: oldReset, newPassword: OTHER_PASSWORD });
    expect(reset.status).toBe(410);
  });

  test("don't change to an address that someone has signed up with since", async () => {
    await accounts.create(ADA, PASSWORD);
    const ada = await logIn();
    await ada.post("/email", { email: "bob@example.com", password: PASSWORD });
    const token = tokenIn((await inbox())[0]);
    await accounts.create("bob@example.com", OTHER_PASSWORD);
    expect((await ada.post("/confirm-email", { token })).status).toBe(410);
    expect((await ada.send("GET", "")).body.email).toBe(ADA);
  });

  test("limit guesses for one account, whose owner can still get in", async () => {
    await accounts.create(ADA, PASSWORD);
    const statuses: number[] = [];
    for (let i = 0; i < 12; i++) statuses.push((await visitor().logIn("not the password")).status);
    expect(statuses).toEqual([...Array(10).fill(401), 429, 429]);
    const { status, headers } = await visitor().logIn();
    expect(status).toBe(429);
    expect(Number(headers.get("retry-after"))).toBeWithin(1, 901);
    expect((await visitor().logIn(PASSWORD, "bob@example.com")).status).toBe(401);

    await visitor().post("/forgot-password", { email: ADA });
    const token = tokenIn((await inbox())[0]);
    const ada = visitor();
    expect((await ada.post("/set-password", { token, newPassword: PASSWORD })).status).toBe(200);
    expect(await ada.isLoggedIn()).toBe(true);
  });

  test("limit how many emails someone gets", async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 7; i++) {
      statuses.push((await visitor().post("/forgot-password", { email: "nobody@example.com" })).status);
    }
    expect(statuses).toEqual([202, 202, 202, 202, 202, 429, 429]);
  });

  test("refuse what makes no sense", async () => {
    await accounts.create(ADA, PASSWORD);
    const status = async (path: string, json: unknown) => (await visitor().post(path, json)).status;
    for (const email of [
      "",
      "ada",
      "a@b",
      "a b@example.com",
      "a@example.com\nbcc:x@y.de",
      "a@x.de,b@y.de",
      1,
    ])
      expect(await status("/sign-up", { email })).toBe(400);
    expect(await status("/login", { email: ADA, password: "x".repeat(257) })).toBe(400);
    expect(await status("/login", { email: ADA })).toBe(400);
    expect(await status("/login", null)).toBe(400);
    expect(await status("/set-password", { token: "x", newPassword: PASSWORD })).toBe(410);
    const { body } = await visitor().post("/login", { email: "ada" });
    expect(body.issues.map(({ path }: any) => path)).toEqual(["email", "password"]);
  });

  test("ask the app about passwords and new accounts", async () => {
    const seen: string[] = [];
    let isFull = true;
    start({
      minPasswordLength: 4,
      checkPassword: (password) => (password === "1234" ? "too common" : undefined),
      onSignUp: async ({ email }) => {
        await database.sql`SELECT 1`;
        if (isFull) throw new Error("no more places");
        seen.push(email);
      },
    });
    await visitor().post("/sign-up", { email: ADA });
    const token = tokenIn((await inbox())[0]);
    const choose = async (newPassword: string) => visitor().post("/set-password", { token, newPassword });
    expect((await choose("123")).status).toBe(422);
    expect((await choose("1234")).body).toEqual({ error: "too common" });
    using _ = spyOn(console, "error").mockImplementation(() => {});
    expect((await choose("12345")).status).toBe(500);
    expect(await accounts.find({ email: ADA })).toBeUndefined();
    isFull = false;
    expect((await choose("12345")).status).toBe(200);
    expect(seen).toEqual([ADA]);
  });

  test("make sessions last while they are used", async () => {
    // It changes the database by hand, which no cache would hear of.
    start({ cacheSeconds: 0 });
    await accounts.create(ADA, PASSWORD);
    const ada = await logIn();
    expect((await ada.send("GET", "")).headers.get("set-cookie")).toBeNull();
    const old = Date.now() - 6 * 60_000;
    await database.sql`UPDATE moradon_account_sessions SET last_seen_at = ${old}, expires_at = ${Date.now() + 9_000}`;
    expect((await ada.send("GET", "")).headers.get("set-cookie")).toContain("Max-Age=2592000");
    const [row] = await database.sql`SELECT * FROM moradon_account_sessions`;
    expect(Number(row.last_seen_at)).toBeGreaterThan(old);
    expect(Number(row.expires_at)).toBeGreaterThan(Date.now() + 29 * 86_400_000);
    await database.sql`UPDATE moradon_account_sessions SET expires_at = ${Date.now() - 1}`;
    expect(await ada.isLoggedIn()).toBe(false);
  });

  test("are listed, the oldest first, with where each is logged in", async () => {
    expect(await accounts.list()).toEqual([]);
    const ada = (await accounts.create(ADA, PASSWORD))!;
    const grace = (await accounts.create("grace@example.com", OTHER_PASSWORD))!;
    await database.sql`UPDATE moradon_accounts SET created_at = created_at - 1000 WHERE id = ${ada.id}`;
    expect(await accounts.list()).toEqual([
      { ...ada, createdAt: ada.createdAt - 1000, devices: 0, lastSeenAt: null },
      { ...grace, devices: 0, lastSeenAt: null },
    ]);
    await logIn();
    await logIn();
    const [listed] = await accounts.list();
    expect(listed).toMatchObject({ email: ADA, devices: 2 });
    expect(listed!.lastSeenAt).toBeGreaterThan(Date.now() - 60_000);
    // A login that ran out doesn't count.
    await database.sql`UPDATE moradon_account_sessions SET expires_at = ${Date.now() - 1}`;
    expect(await accounts.list()).toMatchObject([
      { email: ADA, devices: 0, lastSeenAt: null },
      { email: "grace@example.com", devices: 0 },
    ]);
  });

  test("get a new password from the app, which keeps the account and ends its logins", async () => {
    const user = (await accounts.create(ADA, PASSWORD))!;
    const ada = await logIn();
    await inbox();
    expect(await accounts.setPassword(user.id, "short").catch((error) => error)).toMatchObject({
      status: 422,
    });
    expect(await ada.isLoggedIn()).toBe(true);
    expect(await accounts.setPassword(user.id, OTHER_PASSWORD)).toBe(true);
    expect(await ada.isLoggedIn()).toBe(false);
    expect((await ada.logIn()).status).toBe(401);
    expect((await ada.logIn(OTHER_PASSWORD)).status).toBe(200);
    expect(await accounts.find({ email: ADA })).toEqual(user);
    expect((await inbox()).map(({ to }) => to)).toEqual([ADA]);
    expect(await accounts.setPassword("nobody", OTHER_PASSWORD)).toBe(false);
  });

  test("can be deleted", async () => {
    const { id } = (await accounts.create(ADA, PASSWORD))!;
    expect(await accounts.create("ADA@example.com", OTHER_PASSWORD)).toBeUndefined();
    const ada = await logIn();
    await accounts.delete(id);
    expect(await ada.isLoggedIn()).toBe(false);
    expect((await ada.logIn()).status).toBe(401);
  });

  test("keep nothing in the database that lets someone in", async () => {
    await accounts.create(ADA, PASSWORD);
    const ada = await logIn();
    await ada.post("/forgot-password", { email: ADA });
    const token = tokenIn((await inbox())[0]);
    const tables = await Promise.all(
      TABLES.slice(0, 3).map((name) => database.sql.unsafe(`SELECT * FROM ${name}`)),
    );
    const everything = JSON.stringify(tables);
    expect(everything).toContain("$argon2id$");
    for (const secret of [PASSWORD, token, ...ada.cookies.values()]) expect(everything).not.toContain(secret);
  });

  test("end open sockets and events when the login ends", async () => {
    start({ origin: "http://localhost" });
    const live = new App()
      .with(database)
      .route("/api/account", accounts.routes)
      .use(accounts.required)
      .ws("/socket", (c) => ({ open: (socket) => socket.send(c.get("user").email) }))
      .get("/events", (c) =>
        c.events(async function* () {
          yield c.get("user").email;
          await new Promise(() => {});
        }),
      );
    await using server = await serve(live, { port: 0, logRequests: false });
    const url = String(server.url).replace(/\/$/, "");
    await accounts.create(ADA, PASSWORD);
    const logIn = async () => {
      const response = await fetch(`${url}/api/account/login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: ADA, password: PASSWORD }),
      });
      return response.headers.get("set-cookie")!.split(";")[0]!;
    };
    expect((await fetch(`${url}/events`)).status).toBe(401);
    const [ended, kept] = [await logIn(), await logIn()];
    const connect = (cookie: string) => {
      const socket = new WebSocket(`${url.replace("http", "ws")}/socket`, { headers: { cookie } } as never);
      const closed = new Promise<CloseEvent>((resolve) => socket.addEventListener("close", resolve));
      const opened = new Promise((resolve) => socket.addEventListener("message", resolve));
      return { socket, closed, opened };
    };
    const [endedSocket, keptSocket] = [connect(ended), connect(kept)];
    const events = await fetch(`${url}/events`, { headers: { cookie: ended } });
    await Promise.all([endedSocket.opened, keptSocket.opened]);
    await fetch(`${url}/api/account/sign-out-others`, { method: "POST", headers: { cookie: kept } });
    const [{ code, reason }, text] = await Promise.all([endedSocket.closed, events.text()]);
    expect([code, reason]).toEqual([1008, "logged out"]);
    expect(text).toContain(ADA);
    expect(keptSocket.socket.readyState).toBe(WebSocket.OPEN);
    keptSocket.socket.close();
  }, 15_000);
});

test("the typed client knows the routes and the user", async () => {
  await using database = new Database("sqlite://:memory:");
  const accounts = new Accounts({
    database,
    mailer: { send: async () => {} },
    origin: "http://localhost",
    rateLimits: new MemoryRateLimits(),
  });
  const app = new App()
    .route("/api/account", accounts.routes)
    .use(accounts.optional)
    .get("/hello", (c) => c.json(c.get("user")?.email ?? "stranger"))
    .use(accounts.required)
    .get("/id", (c) => c.json(c.get("user").id));
  const api = client<typeof app>(http("http://localhost", app.fetch));
  expect((await api.get("/hello")).body).toBe("stranger");
  expect((await api.get("/id")).status).toBe(401);
  const login = await api.post("/api/account/login", { json: { email: ADA, password: PASSWORD } });
  if (login.ok) login.body.email satisfies string;
  expect(login.status).toBe(401);
});

test("devices have names that people know", () => {
  expect(nameDevice(FIREFOX)).toBe("Firefox on Linux");
  expect(
    nameDevice(
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1",
    ),
  ).toBe("Safari on iPhone");
  expect(
    nameDevice(
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0",
    ),
  ).toBe("Edge on Windows");
  expect(nameDevice("curl/8.0")).toBe("Unknown device");
});

test("limits count an IPv6 network as one client", () => {
  expect(networkOf("192.0.2.1")).toBe("192.0.2.1");
  expect(networkOf("::ffff:192.0.2.1")).toBe("192.0.2.1");
  expect(networkOf("2001:db8:0:1::5")).toBe("2001:db8:0:1::/64");
  expect(networkOf("2001:DB8:0:1:9:9:9:9")).toBe("2001:db8:0:1::/64");
  expect(networkOf("::1")).toBe("0:0:0:0::/64");
});
