# API documentation

One line adds a page that lists your routes and lets people try them:

```ts
// app.ts
import { App } from "moradon";
import { z } from "zod";

const NewBook = z.object({ title: z.string().min(1) });

export default new App()
  .docs("/docs", { title: "Books API" })
  .post("/books", { json: NewBook }, (c, { json }) => c.json(json, 201));
```

- `/docs` is the page.
- `/docs/openapi.json` is the same as an OpenAPI 3.1 document. Use it to generate clients in other languages, or import it into tools such as Postman.

Paths, parameters and [schemas](validation.md) are included automatically, also those of mounted apps. Zod and ArkType schemas can be described. A library that can't describe its schemas still validates, but the page shows no fields for them.

## Describe a route

TypeScript types don't exist at run time, so the page can't know what a handler returns. Add that with `docs`:

```ts
app.get(
  "/books/:id",
  {
    docs: {
      summary: "Get a book",
      replies: { 200: Book, 404: "There is no such book" },
    },
  },
  getBook,
);
```

| Option | What it is |
| --- | --- |
| `summary` | A few words, shown in the list |
| `description` | A longer text |
| `tag` | The group it's listed in. By default the first part of the path, not counting `api` |
| `replies` | Responses by status code, as a schema or a text |

`replies` is only documentation. Moradon doesn't check that your handler returns it.

## Hide routes

- **One route:** `{ docs: false }`.
- **The whole page:** it shows how your API is built. To show it only to logged-in users, add it after the middleware that checks the login:

```ts
app.use(accounts.required).docs("/docs", { title: "Internal API" });
```
