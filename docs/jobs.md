# Background jobs

A job is work that runs outside of a request, such as sending an email or making an invoice. Jobs are saved in your [database](database.md), so they survive a restart and you need no separate queue such as Redis.

```ts
// create-app.ts
import { App, type Database, Jobs } from "moradon";
import { z } from "zod";

const SignUp = z.object({ name: z.string().min(1) });

export function createApp(database: Database, send: (text: string) => void) {
  const jobs = new Jobs({ database });

  const welcome = jobs.define("welcome", async (input: { name: string }) => {
    send(`Welcome, ${input.name}!`);
  });

  const app = new App()
    .with(jobs)
    .post("/sign-up", { json: SignUp }, async (c, { json }) => {
      await welcome.add({ name: json.name });
      return c.body(null, 202);
    });

  return { app, jobs };
}
```

1. `jobs.define(name, handler)` describes a kind of job. The handler gets the input, and as a second argument `{ id, attempt, signal }`, which the sections below explain.
2. `.add(input)` saves one. The request returns without waiting for it to run.
3. `.with(jobs)` makes the processes that serve the app also run its jobs.

## Schedules

Run something repeatedly with `every`:

```ts
jobs.every("daily-report", { cron: "0 7 * * *", timeZone: "Europe/Berlin" }, () => reports.send());
jobs.every("refresh-prices", { minutes: 5 }, () => prices.refresh());
```

- Only one process does each run, even if the app has several.
- If the app was down at the scheduled time, the job runs once after the next start.
- If the previous run hasn't finished, the next one is skipped.

`timeZone` is `UTC` unless you set it.

## Delay a job or avoid duplicates

```ts
await reminder.add(input, { delaySeconds: 3600 });  // run in an hour
await sync.add(input, { key: `user-${userId}` });   // skip if one with this key is waiting or running
```

## Add a job in a transaction

A job added inside a transaction is only saved if the transaction is. So there is never an order without its invoice, or an invoice without its order:

```ts
await database.transaction(async () => {
  await orders.add(order);
  await makeInvoice.add({ orderId: order.id });
});
```

## Retries

If a job throws, it is retried after 10 seconds, and then after three times as long each time. It is tried 8 times in all, which takes about 3 hours. After that it is logged as an error and kept for 30 days:

```ts
const failed = await jobs.failed(); // list them
await jobs.retry(failed[0].id);     // start one again
```

If retrying can't help, throw `GiveUpError` to stop:

```ts
import { GiveUpError } from "moradon";

throw new GiveUpError("the customer no longer exists");
```

## Jobs can run twice

If a process crashes after the work is done but before that is saved, another process runs the job again. Write jobs so that this does no harm. When you call another service, send it the job's `id`, which stays the same for each try. Many APIs accept it as an idempotency key and ignore the repetition:

```ts
jobs.define("charge", async (input: Charge, { id }) => {
  await payments.charge(input, { idempotencyKey: id });
});
```

## Time limits and stopping

One try can take 5 minutes. When the time is up, or the app stops, calls made with Moradon's [`fetch`](request-response.md#stop-work-when-the-client-leaves) are cancelled. Pass the job's `signal` to anything else that can take long:

```ts
jobs.define("export", (input: Export, { signal }) => makeExport(input, signal), {
  timeoutSeconds: 1800,
  attempts: 3,
});
```

When the app stops, running jobs have 5 seconds to finish. Those that don't are started again by the next process.

## Options

| Option | Default | What it does |
| --- | --- | --- |
| `new Jobs({ concurrency })` | `10` | Jobs that each process runs at the same time |
| `define(…, { attempts })` | `8` | Tries before a job counts as failed |
| `define(…, { timeoutSeconds })` | `300` | Time limit for one try |

## Run jobs in a separate process

Jobs share a process with your requests, so a job that computes for a long time slows requests down. You can use [threads](threads.md) for the computation, or move all jobs into a program of their own:

In the program that serves the app, set `concurrency` to `0`. It then adds jobs but runs none:

```ts
// create-app.ts
const jobs = new Jobs({ database, concurrency: 0 });
```

The other program defines the same jobs and runs them. It has no app that would start the database and the jobs, so start them yourself:

```ts
// worker.ts
import { Database, Jobs } from "moradon";

const database = new Database("sqlite://data/app.db");
const jobs = new Jobs({ database });

jobs.define("welcome", async (input: { name: string }) => {
  console.log(`Welcome, ${input.name}!`);
});

await database.start();
await jobs.start();
```

The worker looks for new jobs once a second. To start them immediately, use PostgreSQL and pass both programs a [`PostgresBus`](clustering.md#several-machines), which sends messages between programs through the database: `new Jobs({ database, bus: new PostgresBus(database) })`.

## Test jobs

In a test, jobs don't run by themselves. `jobs.runDue()` runs all that are due and waits for them:

```ts
// app.test.ts
import { expect, test } from "bun:test";
import { Database } from "moradon";
import { visitor } from "moradon/testing";
import { createApp } from "./create-app.ts";

test("sends a welcome message", async () => {
  await using database = new Database("sqlite://:memory:");
  const sent: string[] = [];
  const { app, jobs } = createApp(database, (text) => sent.push(text));

  await visitor(app).post("/sign-up", { json: { name: "Ada" } });
  await jobs.runDue();
  expect(sent).toEqual(["Welcome, Ada!"]);
});
```
