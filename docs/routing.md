# Routing

A route connects an HTTP method and a path to a handler, the function that returns the response.

```ts
// app.ts
import { App } from "moradon";

export default new App()
  .get("/books", (c) => c.json(["Dune", "Emma"]))
  .post("/books", (c) => c.text("created", 201))
  .delete("/books/:id", (c) => c.body(null, 204));
```

## Methods

`App` has a function for each method: `get`, `post`, `put`, `patch`, `delete`, `head` and `options`. A `GET` route also answers `HEAD` requests.

## Path parameters

A part of the path that starts with `:` matches any single segment:

```ts
app.get("/users/:userId/books/:bookId", (c) => {
  const userId = c.req.param("userId");
  const { bookId } = c.req.params(); // or all at once
  return c.json({ userId, bookId });
});
```

- Parameters are always strings. To convert and check them, use a [schema](validation.md#path-parameters).
- Their names are typed, so `c.req.param("usrId")` is a type error.
- They are URL-decoded, so a value can contain slashes and dots, such as `../secret`. Check a value before you use it in a file path.

## Wildcards

`*` at the end matches the rest of the path:

```ts
app.get("/files/*", (c) => c.text(c.req.param("*")));
// GET /files/images/logo.png → "images/logo.png"
```

## Which route is used

**The order in which you add routes doesn't matter.** The most specific route is used: a fixed segment first, then a parameter, then a wildcard.

```ts
app
  .get("/users/:id", getUser)
  .get("/users/me", getMe); // GET /users/me always comes here
```

Adding two routes with the same method and path throws an error at startup, because one of them could never run.

## Group routes

Create an `App` for each group, and mount it under a prefix with `route`:

```ts
const books = new App()
  .get("/", (c) => c.json([]))
  .get("/:id", (c) => c.json({ id: c.req.param("id") }));

const app = new App().route("/books", books); // GET /books and GET /books/:id
```

[Middleware](middleware.md) and [error handlers](error-handling.md) of `books` apply only to its own routes. Add everything to `books` before you mount it. Adding to it later throws an error.

## Unknown paths and methods

- A path without a route gets a `404` with `{ "error": "not found" }`.
- A path that has routes, but not for this method, gets a `405` with an `Allow` header.

Change the `404` with `notFound`:

```ts
app.notFound((c) => c.json({ error: `there is nothing at ${c.req.path}` }, 404));
```
