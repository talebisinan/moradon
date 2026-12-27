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
    const { name } = c.req.valid("json"); // validated, and typed as a string
    return c.json({ name }, 201);
  });
```

```ts
// main.ts
import { serve } from "moradon";

await serve(new URL("./app.ts", import.meta.url), { port: 3000 });
```

Run it with `bun main.ts`. Invalid input gets a 400 response that says what is wrong.

`serve` with a file URL starts one worker process per CPU core. To run everything in a single process, pass the app itself: `serve(app)`.

The client is typed from the same routes, without code generation:

```ts
// client.ts
import { client, http } from "moradon/client";
import type app from "./app.ts";

const api = client<typeof app>(http("http://localhost:3000"));
const response = await api.post("/users", { json: { name: "Ada" } });
```

## Features

| Feature                                               | Details                                                                                                               |
| ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| [Routing](docs/routes.md)                             | Path parameters, middleware, and validation with Zod, Valibot or ArkType                                              |
| [Typed client](docs/client.md)                        | Knows every route, input and response of your app                                                                     |
| [SQL](docs/database.md)                               | Plain SQL queries for SQLite and PostgreSQL, with transactions and migrations. There is no ORM                        |
| [User accounts](docs/accounts.md)                     | Sign-up, login, password reset and sessions                                                                           |
| [Background jobs](docs/jobs.md)                       | Retries and cron schedules, stored in your SQL database                                                               |
| [Live updates](docs/live-updates.md)                  | WebSockets and server-sent events                                                                                     |
| [Email](docs/accounts.md#email)                       | Sending over SMTP                                                                                                     |
| [API documentation](docs/routes.md#api-documentation) | An OpenAPI document and a page to try your routes                                                                     |
| [Security](docs/protection.md)                        | CSRF protection and request timeouts by default, and rate limiting                                                    |
| [Clustering](docs/processes.md)                       | One worker process per CPU core, with [messaging between workers](docs/processes.md#how-workers-share-state) built in |

## Create a project

You need Bun 1.4.5 or newer.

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

## Shared memory

Apps are served over HTTP. If two of your services run on the same Linux machine, they can also call each other through [shared memory](docs/shared-memory.md), which skips the network:

| Time for a small `GET` request  | HTTP  | Shared memory |
| ------------------------------- | ----- | ------------- |
| Calls directly after each other | 30 µs | 1.7 µs        |
| Calls with a pause in between   | 49 µs | 12 µs         |

With one request at a time and no pauses, that is 15 to 18 times faster, depending on the request.

Moradon's own work is a small part of an HTTP request: routing a small one, checking it and writing the reply takes 1 to 3 µs. [Speed](docs/speed.md) has all measurements and explains how they were made.

## Contributing

See [Working on Moradon](CONTRIBUTING.md).

## License

[MIT](LICENSE)
