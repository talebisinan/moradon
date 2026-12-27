# Middleware

Middleware is code that runs before or after your handlers, for example to check a login or add a header. Add it with `use`:

```ts
// app.ts
import { after, App, before, HttpError, provide } from "moradon";

export default new App()
  .get("/health", (c) => c.text("ok")) // added before the middleware, so it skips it
  .use(before((c) => console.log(c.req.method, c.req.path)))
  .use(after((c, response) => response.headers.set("x-version", "1.2.0")))
  .use(
    provide("user", (c) => {
      const name = c.req.header("x-user");
      if (!name) throw new HttpError(401, "please log in");
      return { name };
    }),
  )
  .get("/me", (c) => c.json(c.get("user")));
```

**Middleware runs only for routes added after it.** That is why `/health` above needs no user, and `/me` does. This includes apps that you mount with [`route`](routing.md#group-routes) after it.

## The three helpers

| Helper | Use it to |
| --- | --- |
| `before(fn)` | Run code before the handler. Return a response to skip the handler and send that instead |
| `after(fn)` | Change the response, such as its headers. It also runs for error responses |
| `provide(name, fn)` | Look something up and pass it to handlers, which read it with `c.get(name)`. The type is inferred |

To reject a request in any of them, throw an [`HttpError`](error-handling.md).

## Write your own

For anything else, write a function that gets the context and `next`. Calling `next()` runs the remaining middleware and the handler, and returns the response:

```ts
import { App, type Middleware } from "moradon";

const timing: Middleware = async (c, next) => {
  const start = performance.now();
  const response = await next();
  response.headers.set("server-timing", `total;dur=${performance.now() - start}`);
  return response;
};

new App().use(timing).get("/", (c) => c.text("hello"));
```

You don't need `try` and `catch` around `next()`. If a handler throws, `next()` returns the error response.

If your middleware sets a variable with `c.set`, name it in the type, so that handlers know it:

```ts
const withRegion: Middleware<{ region: string }> = (c, next) => {
  c.set("region", c.req.header("x-region") ?? "eu");
  return next();
};
```

To read a variable that earlier middleware has set, list it in the type too. The three helpers can't do that, because they don't know what ran before them, so write the function in full. [Require a login](sessions.md#require-a-login) is an example.

## Use it for some routes only

Put those routes in an app of their own, add the middleware there, and mount it:

```ts
const admin = new App().use(requireAdmin).get("/stats", getStats);

const app = new App()
  .get("/", home) // requireAdmin doesn't run here
  .route("/admin", admin);
```

If the routes of a mounted app read a variable that the outer app provides, declare it. The compiler then checks that the outer app really provides it:

```ts
const orders = new App<{ user: User }>().get("/", (c) => c.json(c.get("user")));
```

## Unknown paths

A path without a route is treated as if its route came last: the request goes through all middleware of the app, and then gets a `404`. So with a login check, a visitor without a login gets a `401` for every path, and can't find out which paths exist.

## Built-in middleware

| Middleware | What it does |
| --- | --- |
| [`cors(options)`](security.md#cors) | Lets pages of other sites call your API |
| [`rateLimit(options)`](security.md#rate-limiting) | Limits how many requests a client can send |
| [`secureHeaders(options)`](security.md#security-headers) | Adds a content security policy and HTTPS-only |
| [`timeout(seconds)`](security.md#timeouts) | Changes how long a request may take |
| [`compress()`](static-files.md#compression) | Compresses responses |
| [`session(options)`](sessions.md) | Remembers a visitor between requests |
| [`accounts.required`](accounts.md) | Rejects requests without a login |
