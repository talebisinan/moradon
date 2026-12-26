import { afterEach, beforeEach, expect, test } from "bun:test";
import { Database, serve } from "moradon";
import { client, http } from "moradon/client";
import { visitor } from "moradon/testing";
import { type ChatApp, createApp } from "./create-app.ts";

let database: Database;
let app: ChatApp;

beforeEach(() => {
  database = new Database("sqlite://:memory:", { migrations: new URL("./migrations/", import.meta.url) });
  app = createApp(database);
});
afterEach(() => database.stop());

test("the chat is only for those who are logged in", async () => {
  const ada = visitor(app);
  expect((await ada.get("/api/me")).body).toBeNull();

  await ada.post("/api/login", { json: { name: "Ada" } });
  expect((await ada.get("/api/me")).body).toEqual({ name: "Ada" });

  await ada.post("/api/logout");
  expect((await ada.get("/api/me")).body).toBeNull();
});

test("what someone says reaches the room with their name", async () => {
  const ada = visitor(app);
  await ada.post("/api/login", { json: { name: "Ada" } });
  const cookie = [...ada.cookies].map(([name, value]) => `${name}=${value}`).join("; ");

  // Sockets need a real server, on any free port.
  await using server = await serve(app, { port: 0 });
  const api = client<ChatApp>(http(server.url.origin), { headers: { cookie } });
  using socket = api.ws("/api/chat");
  const heard = new Promise((resolve) => socket.on("message", resolve));
  socket.on("open", () => socket.send({ text: "hello" }));
  expect(await heard).toMatchObject({ from: "Ada", text: "hello" });
});
