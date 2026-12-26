import { expect, test } from "bun:test";
import { visitor } from "moradon/testing";
import app from "./app.ts";

test("a name is greeted", async () => {
  const answer = await visitor(app).post("/greetings", { json: { name: "Ada" } });
  expect(answer.status).toBe(201);
  expect(answer.body).toEqual({ message: "Hello, Ada!" });
});

test("an empty name is refused", async () => {
  const answer = await visitor(app).post("/greetings", { json: { name: "" } });
  expect(answer.status).toBe(400);
});
