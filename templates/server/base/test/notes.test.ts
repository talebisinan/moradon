import { afterEach, beforeEach, expect, test } from "bun:test";
import { Database } from "moradon";
import { visitor } from "moradon/testing";
import { createApp } from "../src/create-app.ts";

let database: Database;
let app: ReturnType<typeof createApp>;

beforeEach(() => {
  database = new Database("sqlite://:memory:", { migrations: new URL("../migrations/", import.meta.url) });
  app = createApp(database);
});
afterEach(() => database.stop());

test("a note can be written, read and deleted", async () => {
  const api = visitor(app);
  const written = await api.post("/api/notes", { json: { text: " buy milk " } });
  if (!written.ok) throw new Error(`status ${written.status}`);
  expect(written.body.text).toBe("buy milk");
  expect((await api.get("/api/notes")).body).toEqual([written.body]);

  const param = { id: written.body.id };
  expect((await api.delete("/api/notes/:id", { param })).status).toBe(204);
  expect((await api.delete("/api/notes/:id", { param })).status).toBe(404);
});

test("an empty note is refused", async () => {
  expect((await visitor(app).post("/api/notes", { json: { text: " " } })).status).toBe(400);
});
