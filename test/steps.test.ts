import { expect, test } from "bun:test";
import { z } from "zod";
import {
  App,
  after,
  before,
  type Context,
  HttpError,
  MemorySessions,
  provide,
  type Session,
  session,
} from "../src/index.ts";
import { Outbox, visitor } from "../src/testing/index.ts";

test("provide gives handlers a value with its type, or refuses", async () => {
  const app = new App()
    .use(
      provide("tenant", async ({ req }) => {
        const name = req.header("x-tenant");
        if (!name) throw new HttpError(400, "which tenant?");
        return { name };
      }),
    )
    .use(provide("start", () => 1))
    .get("/", (c) => {
      c.get("start") satisfies number;
      return c.json(c.get("tenant").name satisfies string);
    });
  expect(await (await app.request("/", { headers: { "x-tenant": "acme" } })).json()).toBe("acme");
  const refused = await app.request("/");
  expect([refused.status, await refused.json()]).toEqual([400, { error: "which tenant?" }]);
});

test("before can answer itself, and after sees each reply", async () => {
  const seen: number[] = [];
  const app = new App()
    .use(
      after(async (_, reply) => {
        await Bun.sleep(1);
        seen.push(reply.status);
        reply.headers.set("x-after", "yes");
      }),
    )
    .use(before((c) => (c.req.query("closed") ? c.text("closed", 503) : undefined)))
    .get("/", (c) => c.text("open"));
  expect(await (await app.request("/")).text()).toBe("open");
  const closed = await app.request("/?closed=1");
  expect([closed.status, closed.headers.get("x-after")]).toEqual([503, "yes"]);
  expect((await app.request("/nothing")).headers.get("x-after")).toBe("yes");
  expect(seen).toEqual([200, 503, 404]);
});

test("visitors keep their own cookies", async () => {
  const app = new App()
    .post("/login", { json: z.object({ name: z.string() }) }, (c) => {
      c.setCookie("name", c.req.valid("json").name, { maxAge: 60 });
      return c.body(null, 204);
    })
    .post("/logout", (c) => {
      c.deleteCookie("name");
      return c.body(null, 204);
    })
    .get("/", (c) => c.json(c.req.cookie("name") ?? null));
  const [ada, bob] = [visitor(app), visitor(app)];
  await ada.post("/login", { json: { name: "Ada" } });
  const answer = await ada.get("/");
  if (answer.ok) answer.body satisfies string | null;
  expect(answer.body).toBe("Ada");
  expect((await bob.get("/")).body).toBeNull();
  expect([...ada.cookies]).toEqual([["name", "Ada"]]);
  await ada.post("/logout");
  expect((await ada.get("/")).body).toBeNull();
});

test("an outbox finds emails and their links", async () => {
  const outbox = new Outbox();
  expect(() => outbox.lastTo("ada@example.com")).toThrow("there is no email to ada@example.com");
  await outbox.send({ to: "ada@example.com", subject: "Hi", text: "Open https://example.com/a#b\nnow" });
  await outbox.send({ to: "bob@example.com", subject: "Hello", text: "no link" });
  expect(outbox.linkTo("ada@example.com").hash).toBe("#b");
  expect(() => outbox.linkTo("bob@example.com")).toThrow('there is no link in "Hello"');
  expect(() => outbox.lastTo("eve@example.com")).toThrow("bob@example.com: Hello");
});

test("each knows what earlier middleware has set", async () => {
  type Visitor = { name: string };
  const greeting = new App<{ user: Visitor }>().get("/", (c) => c.text(`hello ${c.get("user").name}`));
  const app = new App()
    .use(session<Visitor>({ store: new MemorySessions() }))
    .post("/login", (c) => {
      c.get("session").start({ name: "Ada" });
      return c.body(null, 204);
    })
    .use(before((c) => (c.get("session").data?.name === "Eve" ? c.text("no", 403) : undefined)))
    .use(
      provide("user", (c) => {
        const { data } = c.get("session");
        if (!data) throw new HttpError(401, "log in first");
        return data;
      }),
    )
    .use(after((c, reply) => reply.headers.set("x-user", c.get("user").name)))
    .use(provide("length", (c) => c.get("user").name.length))
    .get("/length", (c) => c.json(c.get("length") satisfies number))
    .route("/greeting", greeting);

  const ada = visitor(app);
  expect((await ada.get("/greeting")).status).toBe(401);
  await ada.post("/login");
  const { body, headers } = await ada.get("/greeting");
  expect([body, headers.get("x-user")]).toEqual(["hello Ada", "Ada"]);
  expect((await ada.get("/length")).body).toBe(3);
});

test("one that is written apart from the app says what it reads", () => {
  const requireUser = provide(
    "user",
    (c: Context<{ session: Session<{ name: string }> }>) => c.get("session").data?.name ?? "nobody",
  );
  new App()
    .use(session<{ name: string }>({ store: new MemorySessions() }))
    .use(requireUser)
    .get("/", (c) => c.text(c.get("user")));
  // @ts-expect-error nothing has set the session
  new App().use(requireUser);
  // @ts-expect-error nothing has set the user yet
  new App().use(before((c) => void c.get("user")));
  // It needs nothing, so any app can use it.
  const logged = before((c) => void c.req.path);
  new App()
    .use(provide("a", () => 1))
    .use(logged)
    .get("/", (c) => c.json(c.get("a")));
});
