# Getting started

Build a small JSON API, run it, and test it. This takes about five minutes.

## 1. Install

You need [Bun](https://bun.com) 1.4.5 or newer. Moradon isn't on npm yet, so install it from GitHub:

```sh
mkdir my-api && cd my-api
bun init --yes
bun add git+https://github.com/talebisinan/moradon.git zod
```

[Zod](https://zod.dev) validates input. You can use Valibot or ArkType instead.

## 2. Create an app

```ts
// app.ts
import { App } from "moradon";

export default new App()
  .get("/", (c) => c.text("Hello World!"))
  .get("/users/:id", (c) => c.json({ id: c.req.param("id") }));
```

- `.get(path, handler)` adds a route for `GET` requests.
- The handler gets a **context**, `c`. `c.req` is the request, and `c.text()` and `c.json()` create the response.
- `:id` matches one part of the path. Read it with `c.req.param("id")`.

## 3. Start the server

```ts
// main.ts
import { serve } from "moradon";
import app from "./app.ts";

await serve(app, { port: 3000 });
```

```sh
bun --watch main.ts
```

The app and the server are in separate files, because tests import `app.ts`, and that shouldn't start a server.

`--watch` restarts the server when you change a file. In another terminal:

```sh
curl http://localhost:3000/users/42
# {"id":"42"}
```

## 4. Validate input

Replace `app.ts` with this version, which adds a `POST` route:

```ts
// app.ts
import { App } from "moradon";
import { z } from "zod";

const NewUser = z.object({ name: z.string().min(1) });

export default new App()
  .get("/", (c) => c.text("Hello World!"))
  .get("/users/:id", (c) => c.json({ id: c.req.param("id") }))
  .post("/users", { json: NewUser }, (c, { json }) => {
    return c.json({ message: `Created ${json.name}` }, 201);
  });
```

`{ json: NewUser }` checks the request body before your handler runs. The handler gets the checked body as `json`, with its type. The `201` is the status code.

```sh
curl -H "content-type: application/json" -d '{"name":"Ada"}' http://localhost:3000/users
# {"message":"Created Ada"}
```

Invalid input never reaches the handler. The client gets a `400` that says what is wrong:

```sh
curl -H "content-type: application/json" -d '{"name":""}' http://localhost:3000/users
# {"error":"invalid json","issues":[{"path":"name","message":"Too small: expected string to have >=1 characters"}]}
```

## 5. Test it

`visitor(app)` calls the app directly, so tests need no running server:

```ts
// app.test.ts
import { expect, test } from "bun:test";
import { visitor } from "moradon/testing";
import app from "./app.ts";

test("creates a user", async () => {
  const response = await visitor(app).post("/users", { json: { name: "Ada" } });
  expect(response.status).toBe(201);
  expect(response.body).toEqual({ message: "Created Ada" });
});

test("rejects an empty name", async () => {
  const response = await visitor(app).post("/users", { json: { name: "" } });
  expect(response.status).toBe(400);
});
```

```sh
bun test
```

## Next steps

- [Routing](routing.md), [validation](validation.md) and [error handling](error-handling.md) cover the basics in more depth.
- [Database](database.md) replaces the fake data with SQLite or PostgreSQL.
- [Clustering](clustering.md) runs the app in several processes. `serve(app)` uses one CPU core, which is fine for development.
- [Create a full project](cli.md#moradon-new) with a database, tests and Docker files, using one command.
- [Examples](../examples) are complete apps to read and run.
