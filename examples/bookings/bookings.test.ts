import { afterEach, beforeEach, expect, test } from "bun:test";
import { Database } from "moradon";
import { Outbox, visitor } from "moradon/testing";
import { createApp } from "./create-app.ts";

const PASSWORD = "a long enough password";
let database: Database;
let outbox: Outbox;
let parts: ReturnType<typeof createApp>;

beforeEach(() => {
  database = new Database("sqlite://:memory:", { migrations: new URL("./migrations/", import.meta.url) });
  outbox = new Outbox();
  parts = createApp({ database, mailer: outbox, origin: "http://localhost" });
});
afterEach(() => database.stop());

/** Someone with an account, who is logged in. */
async function person(name: string) {
  const email = `${name}@example.com`;
  await parts.accounts.create(email, PASSWORD);
  const browser = visitor(parts.app);
  await browser.post("/account/login", { json: { email, password: PASSWORD } });
  return browser;
}

const at = (time: string) => `2099-03-01T${time}:00Z`;
const meeting = (from: string, to: string, roomId = "oak") => ({
  json: { roomId, title: "Planning", startsAt: at(from), endsAt: at(to) },
});

test("a room can't be booked twice for the same time", async () => {
  const [ada, bob] = [await person("ada"), await person("bob")];
  expect((await ada.post("/bookings", meeting("09:00", "10:00"))).status).toBe(201);
  expect((await bob.post("/bookings", meeting("09:30", "10:30"))).status).toBe(409);
  // One that starts when the other ends is fine, and so is another room.
  expect((await bob.post("/bookings", meeting("10:00", "11:00"))).status).toBe(201);
  expect((await bob.post("/bookings", meeting("09:30", "10:30", "birch"))).status).toBe(201);
});

test("of many who book at once, one gets the room", async () => {
  const ada = await person("ada");
  const answers = await Promise.all(
    Array.from({ length: 10 }, () => ada.post("/bookings", meeting("09:00", "10:00"))),
  );
  expect(answers.filter(({ status }) => status === 201)).toHaveLength(1);
  expect(answers.filter(({ status }) => status === 409)).toHaveLength(9);
});

test("only the person who made a booking can cancel it", async () => {
  const [ada, bob] = [await person("ada"), await person("bob")];
  const booked = await ada.post("/bookings", meeting("09:00", "10:00"));
  if (!booked.ok) throw new Error("the room wasn't booked");
  const param = { id: booked.body.id };
  expect((await bob.delete("/bookings/:id", { param })).status).toBe(403);
  expect((await ada.delete("/bookings/:id", { param })).status).toBe(204);
  const query = { roomId: "oak", from: at("00:00"), to: at("23:00") };
  expect((await ada.get("/bookings", { query })).body).toEqual([]);
});

test("a reminder is sent, unless the booking was cancelled", async () => {
  const ada = await person("ada");
  const soon = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
  const book = (title: string, from: number) =>
    ada.post("/bookings", { json: { roomId: "oak", title, startsAt: soon(from), endsAt: soon(from + 2) } });
  await book("Stays", 5);
  const cancelled = await book("Goes", 8);
  if (cancelled.ok) await ada.delete("/bookings/:id", { param: { id: cancelled.body.id } });
  await parts.jobs.runDue();
  expect(outbox.mails.map(({ subject }) => subject)).toEqual(["Soon: Stays"]);
});

test("strangers and impossible times are refused", async () => {
  expect((await visitor(parts.app).post("/bookings", meeting("09:00", "10:00"))).status).toBe(401);
  const ada = await person("ada");
  expect((await ada.post("/bookings", meeting("10:00", "09:00"))).status).toBe(400);
  expect((await ada.post("/bookings", meeting("09:00", "10:00", "attic"))).status).toBe(404);
});
