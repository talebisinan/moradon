# Settings and logs

## Example: a greeting from the environment

This reads one setting, which has a default, and logs each greeting. To run it, [install Moradon and Zod](getting-started.md#install) in a folder and add these files:

```ts
// app.ts
import { App, log, settings } from "moradon";
import { z } from "zod";

const { GREETING } = settings({ GREETING: z.string().default("Hello") });

export default new App().get("/:name", (c) => {
  log.info("greeted", { name: c.req.param("name") });
  return c.text(`${GREETING}, ${c.req.param("name")}!`);
});
```

```ts
// main.ts
import { serve } from "moradon";
import app from "./app.ts";

await serve(app);
```

```sh
GREETING=Hi bun main.ts
```

Open http://localhost:3000/Ada. The answer is `Hi, Ada!`, and the terminal shows the line that was logged.

## Settings

```ts
const { DATABASE_URL, PAGE_SIZE } = settings({
  DATABASE_URL: z.string(),
  PAGE_SIZE: z.coerce.number().default(20),
});
```

This reads environment variables, for which Bun also reads `.env`. If any are missing or wrong, the app doesn't start, and one error lists all of them. It doesn't show their values.

## Logs

`serve` logs each request over HTTP, and each error with its cause. For more, there is `log`:

```ts
log.info("order placed", { orderId: 7 });
log.error("payment failed", { orderId: 7, error });
```

- While you develop it's text. Otherwise it's a line of JSON for each message, which most services for logs understand.
- **All that is logged for one request has the same `requestId`**, wherever in the code that is. The reply has it as `X-Request-Id`.
- Details with names such as `password`, `token` or `cookie` are hidden. A request's query isn't logged.
- `log.with({ job: 3 })` adds a detail to each message. `LOG_LEVEL` is `debug`, `info`, `warn` or `error`, and `LOG_FORMAT` is `text` or `json`.
- Logging a request takes about 10 µs, against about 90 µs for the request itself. `serve(url, { logRequests: false })` turns it off.
