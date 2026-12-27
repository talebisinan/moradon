# Validation

Pass a schema as the second argument of a route. Moradon checks the input before your handler runs, and passes the result to the handler with its type.

```ts
// app.ts
import { App } from "moradon";
import { z } from "zod";

const NewBook = z.object({
  title: z.string().min(1),
  year: z.number().int(),
});

export default new App().post("/books", { json: NewBook }, (c, { json }) => {
  // json is { title: string; year: number }
  return c.json({ id: 1, ...json }, 201);
});
```

You can validate three parts of a request: `json` (the body), `query` and `param`. Use as many as you need:

```ts
app.put("/books/:id", { param: Id, query: Options, json: NewBook }, (c, { param, query, json }) => {
  // …
});
```

## Supported libraries

Zod, Valibot, ArkType, and any other library that implements [Standard Schema](https://standardschema.dev), an interface that validation libraries share. Moradon doesn't include one, so install the one you prefer.

## Query parameters

Query parameters arrive as strings. Use a schema that converts them:

```ts
const Page = z.object({
  page: z.coerce.number().int().min(1).default(1),
  search: z.string().optional(),
});

app.get("/books", { query: Page }, (c, { query }) => {
  return c.json(books.list(query.page, query.search)); // page is a number
});
```

## Path parameters

```ts
const Id = z.object({ id: z.coerce.number().int() });

app.get("/books/:id", { param: Id }, (c, { param }) => c.json(books.find(param.id)));
```

## What the client gets

Invalid input gets a `400` that lists every problem:

```json
{
  "error": "invalid json",
  "issues": [
    { "path": "title", "message": "Too small: expected string to have >=1 characters" },
    { "path": "year", "message": "Invalid input: expected number, received undefined" }
  ]
}
```

The word after `invalid` is the part of the request that failed: `json`, `query` or `param`. `path` is the field in it.

| Problem | Status |
| --- | --- |
| The input doesn't match the schema | `400` with `issues` |
| The body can't be parsed as JSON | `400` with `{ "error": "the body is no JSON" }` |
| The `Content-Type` isn't `application/json` or doesn't end in `+json` | `415` |

To send a different response, handle [`InvalidInputError`](error-handling.md#validation-errors).

## Validate in the handler

For a check that needs your data, throw an [`HttpError`](error-handling.md) in the handler:

```ts
app.post("/books", { json: NewBook }, async (c, { json }) => {
  if (await books.exists(json.title)) throw new HttpError(409, "this book already exists");
  return c.json(await books.add(json), 201);
});
```
