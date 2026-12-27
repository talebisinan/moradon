# Routes and middleware

## Example: a list of books

One route reads a parameter, and the other checks its input. To run it, [install Moradon and Zod](getting-started.md#install) in a folder and add these files:

```ts
// app.ts
import { App, HttpError } from "moradon";
import { z } from "zod";

const NewBook = z.object({ title: z.string().min(1) });
const books = [{ id: 1, title: "Dune" }];

export default new App()
  .get("/books/:id", (c) => {
    const book = books.find(({ id }) => id === Number(c.req.param("id")));
    if (!book) throw new HttpError(404, "there is no such book");
    return c.json(book);
  })
  .post("/books", { json: NewBook }, (c) => {
    const book = { id: books.length + 1, ...c.req.valid("json") };
    books.push(book);
    return c.json(book, 201);
  });
```

```ts
// app.test.ts
import { expect, test } from "bun:test";
import { visitor } from "moradon/testing";
import app from "./app.ts";

test("a book can be added and read", async () => {
  const api = visitor(app);
  expect((await api.post("/books", { json: { title: "Emma" } })).status).toBe(201);
  expect((await api.get("/books/:id", { param: { id: 2 } })).body).toEqual({ id: 2, title: "Emma" });
  expect((await api.post("/books", { json: { title: "" } })).status).toBe(400);
});
```

`bun test` runs it.

## Routes

- `get`, `post`, `put`, `patch`, `delete`, `head` and `options` add a route. `/users/:id` has a parameter, and `/files/*` takes the rest of the path.
- **The order of routes doesn't matter.** A fixed segment goes before a parameter, and that before `*`. Two routes for the same path are an error.
- `c.req` has the request: `param`, `query`, `header`, `json`, `text`, `bytes` and `formData`.
- `c.json`, `c.text`, `c.html`, `c.body` and `c.redirect` make the reply. The status comes second: `c.json(user, 201)`. `c.body` also takes a `Bun.file` or a stream.
- An unknown path is a 404, and a wrong method a 405.

`c.req.param` is decoded, so it may contain `/` and `..`. Check it before you use it as the path of a file.

## Checked inputs

Schemas go between the path and the handler, for `json`, `query` and `param`. Any library that follows [Standard Schema](https://standardschema.dev) works, such as Zod, Valibot or ArkType.

```ts
const NewUser = z.object({ name: z.string().min(1) });

app.post("/users", { json: NewUser }, (c) => {
  const user = c.req.valid("json"); // { name: string }
  return c.json(users.add(user), 201);
});
```

An invalid input is a 400 that lists what is wrong and where. If a route checks `json`, the request also needs the content type `application/json`, or one that ends in `+json`. Any other is a 415.

## Middleware

It runs around the routes that are added after it. Most middleware does one of three things, and there is a function for each:

```ts
new App()
  .get("/health", (c) => c.text("fine")) // open to all
  // Finds something for the handlers, or refuses the request.
  .use(
    provide("tenant", async (c) => {
      const tenant = await tenants.find(c.req.header("x-tenant"));
      if (!tenant) throw new HttpError(404, "there is no such tenant");
      return tenant;
    }),
  )
  // Does something first. If it returns a reply, that is the answer.
  .use(before((c) => (isClosed() ? c.text("back at 9", 503) : undefined)))
  // Does something with each reply, errors too.
  .use(after((c, reply) => reply.headers.set("x-version", VERSION)))
  .get("/me", (c) => c.json({ name: c.get("tenant").name })); // knows the tenant's type
```

For anything else, write it in full. This is all that there is to it:

```ts
const measured: Middleware = async (c, next) => {
  const start = performance.now();
  const reply = await next(); // the middleware and the handler after this
  metrics.record(c.req.path, reply.status, performance.now() - start);
  return reply;
};
```

- `Middleware<{ tenant: Tenant }>` is for one that calls `c.set("tenant", …)`.
- Options go into a function around it: `const measured = (metrics: Metrics): Middleware => async (c, next) => …`.
- To use something for some routes only, put those in an app of their own and mount it with `app.route`.
- It also runs for paths that have no route, so one that refuses strangers doesn't reveal what exists.
- `next()` never throws. An error is a reply by then, which `onError` has made.
- `cors`, `rateLimit`, `secureHeaders` and `timeout` are included. `rateLimit({ name: "login", limit: 10, windowSeconds: 60 })` counts by the client's address, or by its network for IPv6. Give it a `key` to count by something else.

## API documentation

```ts
app.docs("/api/docs", { title: "Notes" });
```

That is a page that lists all routes with their inputs, and lets you try them. It needs no other server. `/api/docs/openapi.json` has the same as an OpenAPI 3.1 document, from which other tools make clients in any language.

What the schemas say is there by itself, if the library can describe them, as Zod and ArkType do. You can add the rest:

```ts
.get("/:id", { docs: { summary: "Get a note", replies: { 200: Note, 404: "There is no such note" } } }, handler)
```

`docs: false` leaves a route out. The page shows how your app is built, so add it after `accounts.required`, or only in development, if that isn't for everyone.

## Larger apps

[Structuring an app](structure.md) shows how to split one up, step by step.

`app.route("/orders", orders)` mounts another app. Chain the calls, since each one extends the app's type. `new App<{ user: User }>()` is for an app that needs variables from the one around it, and the compiler checks that they are there.

**The domain stays out of the routes.** It throws its own errors, and `onError` says what they mean for a client. Errors that it doesn't answer go to the app around, and in the end become a 500 that reveals nothing.

```ts
const orders = new App()
  .onError((error, c) => {
    if (error instanceof OrderNotFound) return c.json({ error: error.message }, 404);
  })
  .get("/:id", (c) => c.json(service.find(c.req.param("id"))));
```

The [shop example](../examples/shop) does this in a complete app.
