# Configuration and logging

## Environment variables

`settings` reads environment variables, checks them with a schema, and gives them the right type:

```ts
// app.ts
import { App, log, settings } from "moradon";
import { z } from "zod";

const { GREETING, MAX_LENGTH } = settings({
  GREETING: z.string().default("Hello"),
  MAX_LENGTH: z.coerce.number().default(20),
});

export default new App().get("/greet/:name", (c) => {
  const name = c.req.param("name").slice(0, MAX_LENGTH); // MAX_LENGTH is a number
  log.info("greeted", { name });
  return c.text(`${GREETING}, ${name}!`);
});
```

If a variable is missing or invalid, the app doesn't start, and the error lists every problem at once. It doesn't include the values, since they can be secret:

```
these environment variables need a look, perhaps in .env:
  DATABASE_URL is missing
```

Bun loads variables from a `.env` file automatically.

## Server options

Pass these as the second argument of `serve`:

```ts
await serve(app, { port: 8080, proxies: 1 });
```

| Option | Default | What it does |
| --- | --- | --- |
| `port` | `PORT`, or `3000` | `0` picks a free port. `server.url` then has it |
| `hostname` | all addresses | The address to listen on |
| `tls` | none | Serves HTTPS: `{ cert, key, passphrase }`, as text |
| `proxies` | `0` | [Proxies in front of the app](security.md#behind-a-proxy) |
| `requestSeconds` | `30` | [Time limit for a request](security.md#timeouts) |
| `maxBodyBytes` | 10 MiB | [Largest request body](security.md#request-size) |
| `stopSeconds` | `10` | How long open requests can take when the server stops |
| `logRequests` | `true` | Logs every request |
| `signals` | `true` | Stops the server on `SIGTERM` and `SIGINT` |
| `shm` | none | Also serves over [shared memory](shared-memory.md) at this path |
| `processes` | one per CPU core | Number of [workers](clustering.md). Only when you pass a URL instead of an app |
| `hangSeconds` | `30` | When a worker that doesn't respond is replaced. Only with workers |

## Start and stop

Register anything that has to be opened before the first request and closed at the end:

```ts
app
  .with(database)                         // has start() and stop() methods
  .onStop(() => metrics.flush());         // only runs at the end
```

`with` accepts any object that has `start`, `stop` or both. They start in the order you add them and stop in reverse order.

When the server gets `SIGTERM`, it stops accepting connections, finishes open requests, runs these `stop` functions, and exits. To stop it from code, call `await server.stop()` on the result of `serve`.

## Logging

`serve` logs every request and every unexpected error. Add your own messages with `log`:

```ts
import { log } from "moradon";

log.info("order placed", { orderId: 7 });
log.error("payment failed", { orderId: 7, error });
```

The levels are `debug`, `info`, `warn` and `error`.

- **Format:** readable text in a terminal, and one line of JSON per message otherwise, which log services can parse.
- **Request ID:** all messages logged during a request have the same `requestId`, so you can find everything that belongs together. The client gets it in the `X-Request-Id` header.
- **Secrets:** details named `password`, `token`, `cookie` and similar are hidden. Query strings aren't logged, because they can contain secrets too.
- **Shared details:** `log.with({ job: 3 })` returns a logger that adds them to every message.

| Variable | Values | Default |
| --- | --- | --- |
| `LOG_LEVEL` | `debug`, `info`, `warn`, `error` | `info`, or `warn` in tests |
| `LOG_FORMAT` | `text`, `json` | Depends on the output, see above |
