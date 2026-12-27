# Heavy work in threads

A handler that waits, such as for a database or another server, holds nobody up. At each `await` the process goes on with other requests, and comes back once the answer is there.

A handler that computes is different: it blocks its whole process until it's done. `Threads` runs such work in other threads, and the handler waits for it like for anything else.

## Example: counting primes

To run it, [install Moradon](getting-started.md#install) in a folder and add these files:

```ts
// primes.ts
export function countPrimes(limit: number): number {
  let count = 0;
  for (let n = 2; n <= limit; n++) {
    let isPrime = true;
    for (let i = 2; i * i <= n && isPrime; i++) isPrime = n % i !== 0;
    if (isPrime) count++;
  }
  return count;
}
```

```ts
// app.ts
import { App, Threads } from "moradon";

const primes = new Threads<typeof import("./primes.ts")>(new URL("./primes.ts", import.meta.url));

export default new App().with(primes).get("/primes/:limit", async (c) => {
  const limit = Math.min(Number(c.req.param("limit")), 5_000_000);
  return c.json(await primes.run("countPrimes", [limit], { signal: c.signal }));
});
```

```ts
// app.test.ts
import { expect, test } from "bun:test";
import { visitor } from "moradon/testing";
import app from "./app.ts";

test("primes are counted", async () => {
  const answer = await visitor(app).get("/primes/:limit", { param: { limit: 100 } });
  expect(answer.body).toBe(25);
});
```

`bun test` runs it. The names, arguments and results of `run` are typed from the module.

## What it changes

Four clients ask for 20 ms of work all the time, while eight others send small requests to the same process:

| The work is done | Small requests/s | Median of a small one | Heavy requests/s |
| --- | --- | --- | --- |
| In the handler | 83 | 81 ms | 50 |
| In four threads | 93,570 | 0.08 ms | 198 |

[Speed](speed.md#how-it-was-measured) says how this was measured.

## When to use it

- **From about a millisecond of work on**, such as resizing images or making PDFs. Handing a call over takes about 10 µs, which is more than a small handler needs in all.
- **Not for work that has to happen even after a crash.** That is what a [job](jobs.md) is for. A job can call `run` too.
- **It doesn't add processors.** With one [worker process](processes.md) per core, all cores together do as much work as before. But small requests no longer wait behind large ones.

## Good to know

- Each process has 2 threads, or as many as `threads` says: `new Threads(url, { threads: 4 })`. They start with the first calls.
- **If too much comes in, it says so.** Once 1000 calls wait (`maxWaiting`), more are refused with a 503 at once.
- **Pass `c.signal`**, so that work ends when the client has gone or the time is up. That ends the thread, and another takes its place. Nothing else can stop code that computes.
- Arguments and results are copied. Each thread has its own copy of the module's variables.
- An `HttpError` that the function throws arrives as one.
- `moradon build` packs the module along if it is named as above, with `new URL("./primes.ts", import.meta.url)`.
