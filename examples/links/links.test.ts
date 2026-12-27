import { afterEach, beforeEach, expect, test } from "bun:test";
import { Database, serve } from "moradon";
import { visitor } from "moradon/testing";
import { createApp } from "./create-app.ts";
import { Links } from "./links.ts";

const LONG = "https://example.com/a/very/long/address?with=a&query=too";
const DAY_MS = 86_400_000;
let database: Database;

beforeEach(() => {
  database = new Database("sqlite://:memory:", { migrations: new URL("./migrations/", import.meta.url) });
});
afterEach(() => database.stop());

test("a short link leads to the long address, and clicks are counted", async () => {
  const app = createApp(database);
  const made = await visitor(app).post("/links", { json: { url: LONG } });
  if (!made.ok) throw new Error("no link was made");
  const { code } = made.body;

  const reply = await app.request(`/${code}`);
  expect(reply.status).toBe(302);
  expect(reply.headers.get("location")).toBe(LONG);
  await app.request(`/${code}`);
  expect((await visitor(app).get("/links/:code", { param: { code } })).body).toMatchObject({ clicks: 2 });
});

test("only web addresses are taken", async () => {
  const api = visitor(createApp(database));
  for (const url of ["javascript:alert(1)", "file:///etc/passwd", "nothing"]) {
    expect((await api.post("/links", { json: { url } })).status).toBe(400);
  }
});

test("a code that is taken is replaced by another", async () => {
  const codes = ["same", "same", "other"];
  const links = new Links(database, () => codes.shift()!);
  expect((await links.shorten(LONG, 1)).code).toBe("same");
  expect((await links.shorten(LONG, 1)).code).toBe("other");
});

test("expired links are removed", async () => {
  const links = new Links(database);
  const { code } = await links.shorten(LONG, 1);
  await links.shorten(LONG, 30);
  expect(await links.removeExpired(new Date(Date.now() + 2 * DAY_MS))).toBe(1);
  expect(await links.follow(code)).toBeUndefined();
});

test("one client can't make links without end", async () => {
  // A real server, since the limit counts by the client's address.
  await using server = await serve(createApp(database), { port: 0 });
  const make = () =>
    fetch(new URL("/links", server.url), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: LONG }),
    });
  const statuses = [];
  for (let i = 0; i < 21; i++) statuses.push((await make()).status);
  expect(statuses.slice(0, 20).every((status) => status === 201)).toBe(true);
  expect(statuses[20]).toBe(429);
});
