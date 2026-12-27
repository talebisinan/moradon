# Request and response

Every handler gets a context, usually called `c`. Read the request from `c.req`, and return a response made by one of the methods of `c`.

```ts
app.get("/search", (c) => {
  const term = c.req.query("q") ?? "";
  return c.json({ term });
});
```

## Read the request

| Call | Returns |
| --- | --- |
| `c.req.param("id")` | A [path parameter](routing.md#path-parameters) |
| `c.req.query("q")` | The first value of a query parameter, or `undefined` |
| `c.req.queries()` | All query parameters. One that is repeated is an array |
| `c.req.header("accept")` | A header, or `undefined` |
| `c.req.cookie("theme")` | A cookie, or `undefined` |
| `await c.req.json()` | The body as JSON, typed `unknown`. Use [validation](validation.md) to get a checked, typed body |
| `await c.req.text()` | The body as text |
| `await c.req.formData()` | The fields and files of an HTML form |
| `await c.req.bytes()` | The body as a `Uint8Array` |
| `c.req.method`, `c.req.path` | `"GET"`, `"/search"` |
| `c.req.ip` | The client's address. [Behind a proxy](security.md#behind-a-proxy), set `proxies` |

## Send a response

Return the result of one of these. The status code is the second argument and defaults to `200`.

```ts
c.json({ id: 1 });                      // application/json
c.json({ id: 1 }, 201);                 // with a status code
c.text("hello");                        // text/plain
c.html("<h1>Hello</h1>");               // text/html
c.redirect("/login");                   // 302, or c.redirect("/new", 301)
c.body(null, 204);                      // no body
c.body(Bun.file("report.pdf"));         // a file, with its content type
c.body(stream, 200, "text/csv");        // a ReadableStream or bytes
```

`c.html` sends the text as it is. Escape anything a user typed with `Bun.escapeHTML(text)`, or they could inject scripts into the page.

## Headers

Set headers before you create the response:

```ts
app.get("/report", (c) => {
  c.header("cache-control", "max-age=60");
  return c.json(report);
});
```

## Cookies

```ts
c.setCookie("theme", "dark", { maxAge: 60 * 60 * 24 * 365 });
c.req.cookie("theme");
c.deleteCookie("theme");
```

Cookies are safe by default: page scripts can't read them (`httpOnly`), they are only sent over HTTPS or to localhost (`secure`), and other sites can't use them (`sameSite: "lax"`). Pass options to change that. Safari doesn't accept `secure` cookies from `http://localhost`, so use `secure: false` there during development.

To store a value that the user can read but not change, use [`SignedCookie`](sessions.md#signed-cookies).

## Stream events

`c.events` sends values one by one as server-sent events:

```ts
app.get("/countdown", (c) =>
  c.events(async function* () {
    for (let n = 3; n > 0; n--) {
      yield { n };
      await Bun.sleep(1000);
    }
  }),
);
```

See [Server-sent events](websockets.md#server-sent-events) for sending live updates to many clients.

## Stop work when the client leaves

If the client disconnects or the request times out, its result is no longer needed. Import `fetch` from `moradon` and outgoing requests are cancelled for you:

```ts
import { App, fetch } from "moradon";

new App().get("/weather", async (c) => {
  const response = await fetch("https://api.example.com/weather");
  return c.json(await response.json());
});
```

This works in any function the handler calls, not only in the handler itself. The global `fetch` keeps running, because it doesn't know about the request.

- **To finish a call no matter what**, such as a payment, pass `signal: null`: `fetch(url, { signal: null })`.
- **For other libraries**, pass them `c.signal`, an `AbortSignal` that aborts at the same moment.
- Database queries aren't cancelled. They run to the end, and the result is dropped.
