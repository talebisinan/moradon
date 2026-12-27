# Background jobs

## Example: a welcome message, sent later

The request adds a job and is answered at once. The message is sent in the background. To run it, [install Moradon and Zod](getting-started.md#install) in a folder and add these files:

```ts
// app.ts
import { App, type Database, Jobs } from "moradon";
import { z } from "zod";

const SignUp = z.object({ name: z.string().min(1) });

export function createApp(database: Database, send: (text: string) => void) {
  const jobs = new Jobs({ database });
  const welcome = jobs.define("welcome", ({ name }: { name: string }) => send(`welcome, ${name}`));
  const app = new App()
    .with(database)
    .with(jobs)
    .post("/sign-up", { json: SignUp }, async (c) => {
      await welcome.add(c.req.valid("json"));
      return c.body(null, 202);
    });
  return { app, jobs };
}
```

```ts
// app.test.ts
import { expect, test } from "bun:test";
import { Database } from "moradon";
import { visitor } from "moradon/testing";
import { createApp } from "./app.ts";

test("the welcome is sent by a job", async () => {
  const database = new Database("sqlite://:memory:");
  const sent: string[] = [];
  const { app, jobs } = createApp(database, (text) => sent.push(text));
  await visitor(app).post("/sign-up", { json: { name: "Ada" } });
  await jobs.runDue();
  expect(sent).toEqual(["welcome, Ada"]);
  await database.stop();
});
```

`bun test` runs it.

## Adding and running jobs

Use a job for work that a request shouldn't wait for, or that has to happen even if a process crashes:

```ts
const jobs = new Jobs({ database });

const makeInvoice = jobs.define("make-invoice", async ({ orderId }: { orderId: string }, { signal }) => {
  await invoices.make(orderId, signal);
});
jobs.every("daily-report", { cron: "0 7 * * *", timeZone: "Europe/Berlin" }, () => reports.send());

app.with(database).with(jobs); // the processes that serve the app also do its jobs

await database.transaction(async () => {
  await orders.add(order);
  await makeInvoice.add({ orderId: order.id }); // there is an invoice if there is an order, and only then
});
```

- **They are kept in the database**, in SQLite or PostgreSQL, so you need nothing else. A job starts at once if any process of the same `serve` has time for it. Programs on other machines, or started on their own, look once a second, or are told at once if all have `new Jobs({ database, bus })` with a [`PostgresBus`](processes.md#several-machines).
- **A job that fails is tried again**, after about 10 seconds at first, then three times as long each time. After 8 times, or `attempts`, it is logged as an error and kept for 30 days: `jobs.failed()` lists those, and `jobs.retry(id)` starts one over. A job can throw `GiveUpError` if trying again wouldn't help.
- **A job may run twice**, such as when a process dies just after the work was done. If a process dies, another one starts its jobs over after 30 seconds. Where that matters, use `id`, which stays the same: many APIs accept it as an idempotency key.
- One try may take 5 minutes, or `timeoutSeconds`. Then `signal` aborts. When the app stops, jobs have 5 seconds to finish, and otherwise start over in another process.
- `add(input, { delaySeconds: 3600 })` waits before it runs. `add(input, { key: orderId })` adds nothing while there already is one with this key.
- `every` takes `{ cron }` or `{ minutes }`, and runs once for all processes. If the app was down at the time, it runs once after the start. If the last run isn't over, the next is left out.
- Each process does 10 jobs at once, or `concurrency`. Work that keeps the processor busy slows down requests, so do that in a program of its own: `serve` the app with `new Jobs({ database, concurrency: 0 })`, which only adds jobs, and call `database.start()` and `jobs.start()` elsewhere.
- Inputs are kept as JSON, for anyone who can read the database. After an update, the new version gets the jobs of the old one.
- In tests, `await jobs.runDue()` does all that is due and then returns.

`database.afterCommit(() => channel.publish(…))` is the light version, for what may be lost in a crash. It runs once the transaction is kept.
