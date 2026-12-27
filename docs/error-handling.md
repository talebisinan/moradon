# Error handling

Throw an `HttpError` to stop and send an error response:

```ts
// app.ts
import { App, HttpError } from "moradon";

const books = new Map([["1", "Dune"]]);

export default new App().get("/books/:id", (c) => {
  const title = books.get(c.req.param("id"));
  if (!title) throw new HttpError(404, "book not found");
  return c.json({ title });
});
```

The client gets a `404` with this body:

```json
{ "error": "book not found" }
```

## Unexpected errors

Any other error becomes a `500` with `{ "error": "internal server error" }`. The client never sees the message, because it could contain private details. The full error is written to your [log](configuration.md#logging).

## Map your own errors to a status

Your business logic shouldn't need to know about HTTP. Let it throw its own errors, and tell the app which status code each one has:

```ts
class OrderNotFound extends Error {}
class OutOfStock extends Error {}

const orders = new App()
  .onError(OrderNotFound, 404)
  .onError(OutOfStock, 409)
  .get("/orders/:id", (c) => c.json(service.find(c.req.param("id"))));
```

- The client gets `{ "error": "<the error's message>" }`, so only map errors whose message anyone may read.
- If a class extends another mapped class, the more specific one is used. The order of the `onError` calls doesn't matter.
- Errors mapped to `500` and above are also logged.

## Custom error responses

Pass a function to build the response yourself. It is called for errors that no class above matches:

```ts
app.onError((error, c) => {
  if (error instanceof PaymentFailed) {
    return c.json({ error: error.message, code: error.code }, 402);
  }
});
```

If the function returns nothing, the error is handled as if the function weren't there.

## Errors in mounted apps

An app handles the errors of its own routes first. An error that it doesn't handle goes to the app it's mounted in, and in the end becomes a `500`. So you can map an error once in the outer app, or differently for each mounted app.

## Validation errors

Invalid input throws an `InvalidInputError`, which the client sees as a [`400` with a list of problems](validation.md#what-the-client-gets). To change that response:

```ts
import { InvalidInputError } from "moradon";

app.onError((error, c) => {
  if (error instanceof InvalidInputError) {
    return c.json({ message: "check your input", fields: error.issues }, 422);
  }
});
```
