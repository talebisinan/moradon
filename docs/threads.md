# Threads

Bun runs your JavaScript on one thread per process. A handler that **waits**, for a database or another server, is no problem: other requests continue in the meantime. A handler that **computes**, such as resizing an image, blocks every other request until it's done.

`Threads` moves that computation to another thread:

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
  return c.json(await primes.run("countPrimes", [limit]));
});
```

`run` takes the name of an exported function and a list of its arguments. Both are typed.

## When to use it

Use it for work that computes for about a millisecond or more, such as images, PDFs or large files. Calling a thread takes about 10 µs, so for shorter work it costs more than it saves.

This shows the difference. Four clients keep requesting 20 ms of computation, while eight others send small requests:

| Where the work runs | Small requests per second | Typical wait for a small request |
| --- | --- | --- |
| In the handler | 83 | 81 ms |
| In four threads | 93,570 | 0.08 ms |

Threads don't make the computation itself faster, and don't add CPU cores. They keep short requests from waiting for long ones.

If the work must finish even after a crash, use a [job](jobs.md). A job can call `run` too.

## Options

| Option | Default | What it does |
| --- | --- | --- |
| `threads` | `2` | Threads in each process |
| `maxWaiting` | `1000` | Calls that can wait for a free thread. Further ones get a `503` immediately, so that they don't pile up |

```ts
new Threads<typeof import("./images.ts")>(new URL("./images.ts", import.meta.url), { threads: 4 });
```

## Things to know

- **Arguments and results are copied**, because threads don't share memory. Variables in the module exist once per thread.
- **Work stops when the client disconnects** or the request times out. Unlike a handler, a thread can be ended from outside, so Moradon ends it and starts another one when needed. To let it finish, pass `{ signal: null }` as the third argument of `run`.
- **An `HttpError`** thrown in the thread reaches your handler as an `HttpError`.
- Write the path as `new URL("./file.ts", import.meta.url)`, so that `moradon build` finds the file and includes it.
