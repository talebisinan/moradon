# Project structure

Moradon doesn't require a folder layout. This page shows one that works well at each size. Start with one file, and split it when it gets hard to read.

## Small: one file

Put all routes in `app.ts`, and start the server in `main.ts`:

```
app.ts        exports the App
main.ts       calls serve()
app.test.ts
```

Keep these two apart because tests import `app.ts`, and importing it shouldn't start a server.

See the [hello example](../examples/hello).

## Medium: separate logic from routes

Once a route does more than read and return data, move that work out of the handler:

```
main.ts           starts the server
routes.ts         HTTP: paths, validation, status codes
notes.ts          logic: rules and errors
sqlite-notes.ts   SQL queries
```

The logic throws its own errors and doesn't use HTTP:

```ts
// notes.ts
export class NoteNotFound extends Error {
  constructor(id: number) {
    super(`note ${id} not found`);
  }
}

export class Notes {
  constructor(private repository: NoteRepository) {}

  read(id: number): Note {
    const note = this.repository.find(id);
    if (!note) throw new NoteNotFound(id);
    return note;
  }
}
```

The routes map those errors to status codes:

```ts
// routes.ts
new App()
  .onError(NoteNotFound, 404)
  .get("/notes/:id", { param: Id }, (c, { param }) => c.json(notes.read(param.id)));
```

This way you can test and reuse the logic without sending requests. See the [notes example](../examples/notes).

## Large: one folder per feature

```
src/
  main.ts             starts the server
  app.ts              reads environment variables, connects the real database
  create-app.ts       combines the features into one App
  products/
    products.ts       logic
    sql-products.ts   SQL queries
    routes.ts
  orders/
    orders.ts
    sql-orders.ts
    routes.ts
migrations/
```

Each `routes.ts` returns a small `App`. `create-app.ts` mounts them:

```ts
// create-app.ts
export function createApp(database: Database) {
  return new App()
    .with(database)
    .route("/products", productRoutes(database))
    .route("/orders", orderRoutes(database));
}
```

`createApp` is a function with the database as a parameter, so that `app.ts` can pass the real database and tests can pass one in memory:

```ts
const app = createApp(new Database("sqlite://:memory:", { migrations }));
```

See the [shop example](../examples/shop). [`moradon new`](cli.md#moradon-new) creates a project with this layout.

## Chain the calls on App

Each call on `App` returns the app with a more specific type. The [typed client](typed-client.md) and typed variables depend on that type, so chain the calls:

```ts
// Good: the type of `app` includes both routes
const app = new App().get("/a", handlerA).get("/b", handlerB);

// Works, but the type of `app` includes no routes
const app = new App();
app.get("/a", handlerA);
app.get("/b", handlerB);
```
