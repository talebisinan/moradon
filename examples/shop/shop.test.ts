import { afterEach, beforeEach, expect, test } from "bun:test";
import { Database, Jobs } from "moradon";
import { Outbox, visitor } from "moradon/testing";
import { createApp } from "./create-app.ts";

let database: Database;
let jobs: Jobs;
let outbox: Outbox;
let app: ReturnType<typeof createApp>;

beforeEach(() => {
  database = new Database("sqlite://:memory:", { migrations: new URL("./migrations/", import.meta.url) });
  jobs = new Jobs({ database });
  outbox = new Outbox();
  app = createApp({ database, mailer: outbox, jobs });
});
afterEach(() => database.stop());

const order = (productId: string, quantity: number) =>
  visitor(app).post("/orders", { json: { email: "ada@example.com", productId, quantity } });

const stockOf = async (id: string) => {
  const answer = await visitor(app).get("/products");
  return answer.ok ? answer.body.find((product) => product.id === id)?.stock : undefined;
};

test("an order takes from the stock and sends a receipt", async () => {
  expect((await order("teapot", 2)).body).toMatchObject({ productId: "teapot", total: 4800 });
  expect(await stockOf("teapot")).toBe(1);

  await jobs.runDue();
  expect(outbox.lastTo("ada@example.com").text).toContain("€48.00");
});

test("nobody can order more than there is", async () => {
  expect((await order("teapot", 4)).status).toBe(409);
  expect(await stockOf("teapot")).toBe(3);

  await jobs.runDue();
  expect(outbox.mails).toBeEmpty();
});

test("an unknown product is a 404", async () => {
  expect((await order("spoon", 1)).status).toBe(404);
});
