# Moradon

A TypeScript web framework for [Bun](https://bun.com), with the parts that most backends need: validation, a typed client, SQL, user accounts, background jobs and WebSockets. It has no required dependencies.

**[Documentation](https://talebisinan.github.io/moradon/)** · [Getting started](docs/getting-started.md) · [Examples](examples) · [API reference](docs/api.md)

> **Status:** version 0.1.0. The API can still change, and Moradon isn't on npm yet.

## Quick start

You need Bun 1.4.5 or newer.

```sh
bun add git+https://github.com/talebisinan/moradon.git zod
```

```ts
// app.ts
import { App } from "moradon";
import { z } from "zod";

const NewUser = z.object({ name: z.string().min(1) });

export default new App()
  .get("/users/:id", (c) => c.json({ id: c.req.param("id") }))
  .post("/users", { json: NewUser }, (c, { json }) => c.json({ name: json.name }, 201));
```

```ts
// main.ts
import { serve } from "moradon";
import app from "./app.ts";

await serve(app, { port: 3000 });
```

```sh
bun main.ts
curl http://localhost:3000/users/42   # {"id":"42"}
```

Invalid input gets a `400` response that says what is wrong.

Call the API with a client that knows its types, without code generation:

```ts
// client.ts
import { client, http } from "moradon/client";
import type app from "./app.ts";

const api = client<typeof app>(http("http://localhost:3000"));
const response = await api.post("/users", { json: { name: "Ada" } });
```

## Create a project

This creates a project with a database, tests, API documentation and Docker files:

```sh
git clone https://github.com/talebisinan/moradon.git
bun moradon/src/cli/main.ts new my-app
cd my-app
bun run dev
```

Add `--accounts` for sign-up and login, or `--page react` for a React frontend.

## Features

| Feature | Details |
| --- | --- |
| [Routing](docs/routing.md) | Path parameters, [middleware](docs/middleware.md) and [error handling](docs/error-handling.md) |
| [Validation](docs/validation.md) | With Zod, Valibot, ArkType or any Standard Schema library |
| [Typed client](docs/typed-client.md) | Knows every route, input and response of your app |
| [Database](docs/database.md) | Plain SQL for SQLite and PostgreSQL, with transactions and migrations |
| [Accounts](docs/accounts.md) | Sign-up, login and password reset, and [sessions](docs/sessions.md) |
| [Background jobs](docs/jobs.md) | Retries and schedules, stored in your database |
| [WebSockets](docs/websockets.md) | Also server-sent events, and channels to reach many clients |
| [API documentation](docs/openapi.md) | An OpenAPI document and a page to try your routes |
| [Frontend](docs/static-files.md) | Static files, and React pages without a build step |
| [Security](docs/security.md) | CSRF protection and timeouts by default, and rate limiting |
| [Clustering](docs/clustering.md) | One process per CPU core, with restarts after a crash |
| [Threads](docs/threads.md) | Heavy computation without blocking other requests |

Two features need another package: [email](docs/email.md) needs `nodemailer`, and [shared memory](docs/shared-memory.md) needs [`shm-transport`](https://github.com/talebisinan/shm-transport).

## Performance

Moradon adds 1 to 3 µs to a request. One process answers about 86,000 requests per second that read a row from SQLite.

Services on the same Linux machine can also call each other through [shared memory](docs/shared-memory.md). With one request at a time, that is 15 to 18 times faster than HTTP.

[Performance](docs/speed.md) has all measurements and how they were made.

## Contributing

See [Working on Moradon](CONTRIBUTING.md).

## License

[MIT](LICENSE)
