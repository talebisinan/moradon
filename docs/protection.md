# Protection and time limits

## Example: a guarded form

Requests from other sites are refused without any code. A rate limit and a shorter time limit take one line each. To run it, [install Moradon and Zod](getting-started.md#install) in a folder and add these files:

```ts
// app.ts
import { App, rateLimit, timeout } from "moradon";

export default new App()
  .use(rateLimit({ name: "messages", limit: 2, windowSeconds: 60 }))
  .use(timeout(5))
  .post("/messages", (c) => c.text("sent", 201));
```

```ts
// app.test.ts
import { expect, test } from "bun:test";
import { serve } from "moradon";
import app from "./app.ts";

test("other sites and too many calls are refused", async () => {
  // A real server, since the limit counts by the client's address.
  await using server = await serve(app, { port: 0 });
  const post = (headers: Record<string, string> = {}) =>
    fetch(new URL("/messages", server.url), { method: "POST", headers });

  expect((await post({ "sec-fetch-site": "cross-site" })).status).toBe(403);
  expect((await post()).status).toBe(201);
  expect((await post()).status).toBe(429);
});
```

`bun test` runs it. The refused request of the other site counts towards the limit too.

## What is on by default

These need no code:

- **Other sites can't change anything.** Browsers would send your users' cookies along with requests of any page (CSRF), so those that aren't `GET` are refused with a 403 when they come from another site. Programs that aren't browsers can send what they like. To let another site in, use `cors({ origin: ["https://app.example.com"] })`. With `cors({ origin: "*" })`, such requests can't have cookies. The check runs just before the handler, so don't change anything in middleware that comes before.
- **Replies have secure headers**, such as `X-Content-Type-Options`. `secureHeaders` adds a policy for scripts, or that the site is for HTTPS only, which depend on the site. While you develop, Bun serves the pages itself, without these headers.
- **A request gets a 503 after 30 seconds** without an answer. `serve(url, { requestSeconds: 10 })` changes that for all, and `.use(timeout(120))` for the routes after it.
- **Behind a proxy**, tell `serve` how many there are, such as `serve(url, { proxies: 1 })`. Otherwise all clients seem to have the proxy's address, and share their limits. Without a proxy leave it out, or clients could make up their address.
- **Bodies** may have up to 10 MiB, unless `maxBodyBytes` says otherwise.

The handler itself can't be stopped from outside, so pass `c.signal` on to what may take long. It aborts when the time is up, and also when the client has gone: `fetch(url, { signal: c.signal })`.
