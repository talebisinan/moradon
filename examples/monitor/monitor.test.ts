import { afterEach, beforeEach, expect, test } from "bun:test";
import { Database } from "moradon";
import { visitor } from "moradon/testing";
import { signatureOf } from "./alert.ts";
import { createParts } from "./create-app.ts";

const SITE = "https://example.com";
const SECRET = "a secret of both sides";
const never = new AbortController().signal;
let database: Database;
let isUp: boolean;

beforeEach(() => {
  isUp = true;
  database = new Database("sqlite://:memory:", { migrations: new URL("./migrations/", import.meta.url) });
});
afterEach(() => database.stop());

/** Stands in for the network. */
const fetch = async () => new Response(null, { status: isUp ? 200 : 503 });

test("the last check of each site is listed", async () => {
  const { app, monitor } = createParts({ database, sites: [SITE], fetch });
  const api = visitor(app);
  expect((await api.get("/api/sites")).body).toEqual([{ url: SITE, last: null }]);
  await monitor.checkAll(never);
  expect((await api.get("/api/sites")).body).toMatchObject([{ url: SITE, last: { isUp: true } }]);
});

test("a webhook hears of each change once, with a valid signature", async () => {
  const received: { isUp: boolean }[] = [];
  using receiver = Bun.serve({
    port: 0,
    async fetch(request) {
      const body = await request.text();
      if (request.headers.get("x-signature") !== signatureOf(body, SECRET)) {
        return new Response(null, { status: 401 });
      }
      received.push(JSON.parse(body));
      return new Response(null, { status: 204 });
    },
  });
  const webhook = { url: receiver.url.href, secret: SECRET };
  const { jobs, monitor } = createParts({ database, sites: [SITE], fetch, webhook });

  for (const next of [true, false, false, true]) {
    isUp = next;
    await monitor.checkAll(never);
    await jobs.runDue();
  }
  expect(received.map((check) => check.isUp)).toEqual([false, true]);
});

test("whoever listens gets each check as it happens", async () => {
  const { app, monitor } = createParts({ database, sites: [SITE], fetch });
  const answer = await visitor(app).get("/api/live");
  if (!answer.ok) throw new Error("there are no events");
  await monitor.checkAll(never);
  for await (const check of answer.body) {
    expect(check).toMatchObject({ url: SITE, isUp: true });
    break;
  }
});
