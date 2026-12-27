# Static files and frontend

Serve a folder with `files`, and an HTML page with its scripts and styles with `page`.

## Static files

```ts
import { App, files } from "moradon";

new App().get("/assets/*", files("./public"));
// GET /assets/logo.png sends ./public/logo.png
```

- A folder is answered with its `index.html`.
- Files whose names start with a dot, such as `.env`, are never sent.
- Browsers check whether a file changed, and only download it again if it did. For files that have a hash in their name, skip that check: `files("./public", { cacheControl: "public, max-age=31536000, immutable" })`.

## Pages

Import an HTML file and pass it to `page`. Bun bundles the TypeScript, React and CSS that it loads, so you need no build step.

```html
<!-- home.html -->
<!doctype html>
<title>Hello</title>
<h1 id="title">Loading</h1>
<script type="module" src="./home-page.ts"></script>
```

```ts
// home-page.ts
/// <reference lib="dom" />
document.querySelector("#title")!.textContent = "Hello from TypeScript";
```

```ts
// app.ts
import { App } from "moradon";
import home from "./home.html";

export default new App().page("/", home);
```

```ts
// main.ts
import { serve } from "moradon";
import app from "./app.ts";

await serve(app, { port: 3000 });
```

Run `bun main.ts` and open http://localhost:3000. During development the page reloads when you change it. Set `NODE_ENV=production` to turn that off.

**Middleware doesn't run for pages**, because Bun serves them directly. Don't put private data in the HTML. Load it from a route, where your login check runs.

## Single-page apps

If the frontend has its own router, such as React Router, use a wildcard. The page then opens for every path without a route:

```ts
app
  .route("/api", api)
  .page("/*", home);
```

For a complete React project, use [`moradon new my-app --page react`](cli.md#moradon-new).

## Compression

Pages and their scripts are compressed automatically when the app runs in [several processes](clustering.md), because Moradon then builds them in advance. With `serve(app)`, Bun serves them uncompressed, which is meant for development. For your routes and `files`, add `compress`:

```ts
import { App, compress } from "moradon";

new App().use(compress()).get("/orders", (c) => c.json(orders));
```

It compresses text and JSON of 1 KiB and more with zstd or gzip, depending on what the browser supports. Don't use it in these cases:

- **Your proxy already compresses**, as Caddy and nginx can. Doing it twice only costs time.
- **A response contains both a secret and text that the visitor chose**, such as a CSRF token next to a search term. An attacker could work out the secret from how the compressed size changes (the BREACH attack).
