# Files and pages

## Example: a page and a folder of files

Bun bundles the page and its script. To run it, [install Moradon](getting-started.md#install) in a folder and add these files:

```html
<!-- home.html -->
<!doctype html>
<title>Hello</title>
<h1 id="title">Loading</h1>
<script type="module" src="./page.ts"></script>
```

```ts
// page.ts
/// <reference lib="dom" />
document.querySelector("#title")!.textContent = "Hello from the page";
```

```ts
// app.ts
import { App, files } from "moradon";
import home from "./home.html";

export default new App().page("/", home).get("/assets/*", files("./public"));
```

```ts
// main.ts
import { serve } from "moradon";
import app from "./app.ts";

await serve(app);
```

```sh
mkdir public && echo "a file" > public/note.txt
bun main.ts
```

Open http://localhost:3000 for the page, and http://localhost:3000/assets/note.txt for the file.

## Pages and folders

```ts
import home from "./home.html";

app.page("/", home).get("/assets/*", files("./public"));
```

If the page has links of its own, such as with React Router, use `app.page("/*", home)`. Then it opens for every path that has no route.

- `files` serves a folder. It leaves out hidden files and anything outside of the folder, and browsers don't load a file again that hasn't changed.
- `page` serves an HTML file. Bun bundles what it loads, such as React and TypeScript. With `serve(app)` or `bun app.ts`, it also reloads the page while you develop, unless `NODE_ENV` is `production`. With several processes, pages are built at the start, or [ahead of time](deploying.md#one-executable), with the plugins in `bunfig.toml` under `[serve.static]`, and their files are at `/_moradon/`. **Middleware doesn't run for pages**, so keep private data in routes.

## Compression

**What pages load is compressed by itself**, with Brotli, when the pages are built. React goes from 212 to 57 kB that way.

For replies of routes and for `files`, add the middleware `compress`:

```ts
app.use(compress()).get("/api/orders", (c) => c.json(orders));
```

It uses zstd or gzip, whichever the browser takes, for text and JSON from 1 KiB on. Leave it out in two cases:

- **A proxy such as Caddy does it already.**
- **A reply has both a secret and text that another site can choose.** Its size would then tell something about the secret.
