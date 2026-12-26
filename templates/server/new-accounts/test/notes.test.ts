import { afterEach, beforeEach, expect, test } from "bun:test";
import { Database, Jobs } from "moradon";
import { Outbox, visitor } from "moradon/testing";
import { createApp } from "../src/create-app.ts";

const PASSWORD = "correct horse battery";

let database: Database;
let jobs: Jobs;
let outbox: Outbox;
let app: ReturnType<typeof createApp>;

beforeEach(() => {
  database = new Database("sqlite://:memory:", { migrations: new URL("../migrations/", import.meta.url) });
  jobs = new Jobs({ database });
  outbox = new Outbox();
  app = createApp({ database, jobs, mailer: outbox, origin: "http://localhost" });
});
afterEach(() => database.stop());

/** Signs up as someone would. */
async function signUp(email: string) {
  const someone = visitor(app);
  await someone.post("/api/account/sign-up", { json: { email } });
  await jobs.runDue();
  const token = outbox.linkTo(email).hash.slice(1);
  const { status } = await someone.post("/api/account/set-password", {
    json: { token, newPassword: PASSWORD },
  });
  expect(status).toBe(200);
  return someone;
}

test("everyone has notes of their own", async () => {
  const [ada, bob] = [await signUp("ada@example.com"), await signUp("bob@example.com")];
  const written = await ada.post("/api/notes", { json: { text: " buy milk " } });
  if (!written.ok) throw new Error(`status ${written.status}`);
  expect(written.body.text).toBe("buy milk");

  expect((await ada.get("/api/notes")).body).toEqual([written.body]);
  expect((await bob.get("/api/notes")).body).toEqual([]);
  const param = { id: written.body.id };
  expect((await bob.delete("/api/notes/:id", { param })).status).toBe(404);
  expect((await ada.delete("/api/notes/:id", { param })).status).toBe(204);
});

test("notes need a login", async () => {
  const stranger = visitor(app);
  expect((await stranger.get("/api/notes")).status).toBe(401);
  expect((await stranger.post("/api/notes", { json: { text: "hello" } })).status).toBe(401);
});

test("an empty note is refused", async () => {
  const ada = await signUp("ada@example.com");
  expect((await ada.post("/api/notes", { json: { text: " " } })).status).toBe(400);
});
