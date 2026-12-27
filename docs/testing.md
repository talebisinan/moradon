# Testing

Test your app with `bun test`. `visitor(app)` calls it directly, so you don't start a server.

```ts
// app.ts
import { App } from "moradon";

export default new App()
  .post("/name/:name", (c) => {
    c.setCookie("name", c.req.param("name"));
    return c.body(null, 204);
  })
  .get("/name", (c) => c.text(c.req.cookie("name") ?? "nobody"));
```

```ts
// app.test.ts
import { expect, test } from "bun:test";
import { visitor } from "moradon/testing";
import app from "./app.ts";

test("each visitor has their own cookies", async () => {
  const ada = visitor(app);
  const bob = visitor(app);

  await ada.post("/name/:name", { param: { name: "Ada" } });

  expect((await ada.get("/name")).body).toBe("Ada");
  expect((await bob.get("/name")).body).toBe("nobody");
});
```

Write the path as it is in the app, `/name/:name`, and pass the value in `param`. A visitor is a [typed client](typed-client.md) that keeps its cookies, like a browser. Create two to test two users.

## Test with a database

Create the app in a function that takes the database. Tests can then pass one in memory, which is fast and starts empty:

```ts
import { Database } from "moradon";

test("saves a todo", async () => {
  const migrations = new URL("./migrations/", import.meta.url);
  await using database = new Database("sqlite://:memory:", { migrations });
  const api = visitor(createApp(database));

  await api.post("/todos", { json: { text: "water the plants" } });
  expect((await api.get("/todos")).body).toMatchObject([{ text: "water the plants" }]);
});
```

`await using` closes the database at the end of the test. If the test also needs the jobs, have `createApp` return both, as in [Test jobs](jobs.md#test-jobs).

## Test emails

`Outbox` is a [mailer](email.md) that keeps emails instead of sending them:

```ts
import { Outbox, visitor } from "moradon/testing";

const outbox = new Outbox();
const app = createApp(database, outbox);

outbox.mails;                      // all emails
outbox.lastTo("ada@example.com");  // the last email to this address
outbox.linkTo("ada@example.com");  // the first link in it, as a URL
```

## Test jobs

Jobs don't run by themselves in tests. `await jobs.runDue()` runs them. See [Test jobs](jobs.md#test-jobs).

## Test with a real server

Two features need a real connection: [WebSockets](websockets.md#test-a-websocket), and rate limits, because they count by IP address and a visitor has none. Start a server on a free port:

```ts
await using server = await serve(app, { port: 0 });
const response = await fetch(new URL("/health", server.url));
```

## Send a raw request

A visitor only accepts the paths and inputs that your app has. To send invalid data, or to request the [API documentation](openapi.md), use `app.request`, which returns a standard `Response`:

```ts
const response = await app.request("/users", { method: "POST", body: "not json" });
expect(response.status).toBe(415);
```
