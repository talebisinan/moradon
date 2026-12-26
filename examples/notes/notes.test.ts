import { expect, test } from "bun:test";
import { visitor } from "moradon/testing";
import { Notes } from "./notes.ts";
import { noteRoutes } from "./routes.ts";
import { SqliteNotes } from "./sqlite-notes.ts";

const start = () => visitor(noteRoutes(new Notes(new SqliteNotes())));

test("a note can be written and read", async () => {
  const api = start();
  expect((await api.post("/notes", { json: { text: "buy milk" } })).status).toBe(201);
  expect((await api.get("/notes/:id", { param: { id: 1 } })).body).toEqual({ id: 1, text: "buy milk" });
});

test("a note that doesn't exist is a 404", async () => {
  const answer = await start().get("/notes/:id", { param: { id: 7 } });
  expect(answer.status).toBe(404);
  expect(answer.body).toEqual({ error: "there is no note 7" });
});
