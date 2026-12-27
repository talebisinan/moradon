# Moradon

A TypeScript web framework for [Bun](https://bun.com).

Moradon handles routing and input validation, and includes what most backends need next: user accounts, background jobs, WebSockets, email and SQL migrations. It has no required dependencies.

> **Status:** version 0.1.0. The API can still change, and Moradon isn't on npm yet.

## Example

```ts
// app.ts
import { App } from "moradon";
import { z } from "zod";

const NewUser = z.object({ name: z.string().min(1) });

export default new App()
  .get("/users/:id", (c) => c.json({ id: c.req.param("id") }))
  .post("/users", { json: NewUser }, (c) => {
    const { name } = c.req.valid("json"); // a string
    return c.json({ name }, 201);
  });
```

## Serve it

```ts
// main.ts
import { serve } from "moradon";

await serve(new URL("./app.ts", import.meta.url), { port: 3000 });
```

Run it with `bun main.ts`. Invalid input gets a 400 response that says what is wrong.

`serve` with a file URL starts one worker process per CPU core. To run everything in a single process, pass the app itself: `serve(app)`.

## Call it

The client is typed from the same routes, without code generation:

```ts
// client.ts
import { client, http } from "moradon/client";
import type app from "./app.ts";

const api = client<typeof app>(http("http://localhost:3000"));
const response = await api.post("/users", { json: { name: "Ada" } });
```

## Features

| Feature | Details |
| --- | --- |
| [Routing](docs/routes.md) | Path parameters, middleware, and validation with Zod, Valibot or ArkType |
| [Typed client](docs/client.md) | Knows every route, input and response of your app |
| [SQL](docs/database.md) | Plain SQL queries for SQLite and PostgreSQL, with transactions and migrations. There is no ORM |
| [User accounts](docs/accounts.md) | Sign-up, login, password reset and sessions |
| [Background jobs](docs/jobs.md) | Retries and cron schedules, stored in your SQL database |
| [Live updates](docs/live-updates.md) | WebSockets and server-sent events |
| [Email](docs/accounts.md#email) | Sending over SMTP |
| [Pages and files](docs/pages.md) | React and TypeScript bundled by Bun, and [compressed](docs/pages.md#compression) |
| [API documentation](docs/routes.md#api-documentation) | An OpenAPI document and a page to try your routes |
| [Security](docs/protection.md) | CSRF protection and request timeouts by default, and rate limiting |
| [Clustering](docs/processes.md) | One worker process per CPU core, with [messaging between workers](docs/processes.md#how-workers-share-state) built in |
| [Threads](docs/threads.md) | Heavy work runs beside the requests, not in their way |

## Create a project

You need Bun 1.4.5 or newer. Only [building one executable](docs/deploying.md#one-executable) needs 1.5.

```sh
git clone https://github.com/talebisinan/moradon.git
bun moradon/src/cli/main.ts new my-app
cd my-app
bun run dev
```

Add `--accounts` for sign-up and login, or `--page react` for a React frontend.

## Add it to an existing project

```sh
bun add git+https://github.com/talebisinan/moradon.git
```

Two features need another package: email needs `nodemailer`, and shared memory needs [`shm-transport`](https://github.com/talebisinan/shm-transport).

## Learn more

- [Getting started](docs/getting-started.md): build and test a first app
- [Structuring an app](docs/structure.md): split up an app that has outgrown one file
- [Examples](examples): seven complete apps, from a single file to an uptime monitor with live updates
- [All documentation](docs/README.md), also [as a website](https://talebisinan.github.io/moradon/)

## Speed

- **Moradon's own work takes 1 to 3 µs** for a small request. Over HTTP, the whole request takes about 30 µs.
- **One process answers** about 86,000 requests per second that read a row from SQLite.
- **Services on the same Linux machine** can also call each other through [shared memory](docs/shared-memory.md). With one request at a time, that is 15 to 18 times faster than HTTP.

[Speed](docs/speed.md) has all measurements and how they were made.

## Contributing

See [Working on Moradon](CONTRIBUTING.md).

## License

[MIT](LICENSE)
