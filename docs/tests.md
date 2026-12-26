# Tests

## Example: two visitors

Each visitor has their own cookies, as two people with two browsers would. To run it, [install Moradon](getting-started.md#install) in a folder and add these files:

```ts
// app.ts
import { App } from "moradon";

export default new App()
  .post("/name/:name", (c) => {
    c.setCookie("name", c.req.param("name"), { secure: false });
    return c.body(null, 204);
  })
  .get("/name", (c) => c.text(c.req.cookie("name") ?? "nobody"));
```

```ts
// app.test.ts
import { expect, test } from "bun:test";
import { visitor } from "moradon/testing";
import app from "./app.ts";

test("each visitor has cookies of its own", async () => {
  const ada = visitor(app);
  const bob = visitor(app);
  await ada.post("/name/:name", { param: { name: "Ada" } });
  expect((await ada.get("/name")).body).toBe("Ada");
  expect((await bob.get("/name")).body).toBe("nobody");
});
```

`bun test` runs it.

## Visitors and emails

An app needs no server to be tested:

```ts
import { Outbox, visitor } from "moradon/testing";

const outbox = new Outbox(); // a mailer that keeps the emails
const app = createApp({
  database: new Database("sqlite://:memory:", { migrations }),
  jobs,
  mailer: outbox,
  origin,
});

const ada = visitor(app); // a typed client that keeps its cookies, as a browser does
await ada.post("/api/account/sign-up", { json: { email: "ada@example.com" } });
await jobs.runDue();
const token = outbox.linkTo("ada@example.com").hash.slice(1);
```

Each `visitor` is someone else. For sockets, serve the app on any free port: `await using server = await serve(app, { port: 0 })`.
