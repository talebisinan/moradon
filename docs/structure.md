# Structuring an app

Start with one file. Split it when it gets hard to read, one step at a time. Each step has a complete [example](../examples).

## 1. One file

With a few routes and little logic, a single `app.ts` is the clearest choice. See [`hello`](../examples/hello).

## 2. Keep the logic apart from the routes

Once a route does more than pass data along, move that work into a file of its own. See [`notes`](../examples/notes):

```
notes/
  main.ts           starts the app
  routes.ts
  notes.ts          the logic
  sqlite-notes.ts   the database
```

The logic doesn't know about requests. It throws errors of its own:

```ts
// notes.ts
read(id: number): Note {
  const note = this.#repository.find(id);
  if (!note) throw new NoteNotFound(id);
  return note;
}
```

The routes decide what those errors mean over HTTP, so each handler stays at one line:

```ts
// routes.ts
new App()
  .onError((error, c) => {
    if (error instanceof NoteNotFound) return c.json({ error: error.message }, 404);
  })
  .get("/notes/:id", { param: Id }, (c) => c.json(notes.read(c.req.valid("param").id)));
```

## 3. A folder for each feature

With several features, give each a folder that holds everything about it. See [`shop`](../examples/shop):

```
shop/
  main.ts             starts the app
  app.ts              reads the settings
  create-app.ts       puts the features together
  migrations/
  products/
    products.ts       what a product is
    sql-products.ts   the database
    routes.ts
  orders/
    orders.ts         the rules for orders
    sql-orders.ts     the database
    receipt.ts        an email, sent by a job
    routes.ts
```

Each `routes.ts` makes a small app, and `create-app.ts` mounts it:

```ts
return new App()
  .with(database)
  .with(jobs)
  .route("/products", productRoutes(products))
  .route("/orders", orderRoutes(orders));
```

Reading `create-app.ts` tells you what the app consists of. To see how orders work, you only open `orders/`.

**Why `app.ts` and `create-app.ts` are separate:** `app.ts` reads the settings and connects to the real database. A test calls `createApp` with a database in memory and an [`Outbox`](tests.md) for the emails.

## 4. Login, sockets and a page

A page gets a folder too, with a file for each component. See [`chat`](../examples/chat):

```
chat/
  create-app.ts
  login.ts          routes for logging in, and a check for the routes after it
  room.ts           the socket
  chat.ts           the logic
  sql-messages.ts   the database
  page/
    page.tsx        shows the login or the room
    room.tsx
    use-chat.ts     the connection to the server
```

## Rules of thumb

- **A file has one job.** If you need "and" to describe it, split it.
- **Name files after what is in them**, such as `orders.ts` and not `utils.ts`.
- **Chain the calls on `App`.** Each call adds to its type, which is where the [typed client](client.md) gets the routes from.
- **Don't split early.** Two short files are harder to follow than one that fits on the screen.

`moradon new` sets up a project in the same way as step 3.
