import { App } from "../app.ts";
import { join, type Path } from "../path.ts";
import { type DescribedRoute, type DocsInfo, toOpenApi } from "./open-api.ts";

const SCRIPT = Bun.file(new URL("./page/docs.js", import.meta.url));
const STYLE = Bun.file(new URL("./page/docs.css", import.meta.url));

/** The page for a document, and the document. They need no other server. */
export function docsRoutes(path: Path, info: DocsInfo, routes: () => readonly DescribedRoute[]) {
  const hidden = { docs: false } as const;
  return new App()
    .get("/", hidden, (c) => {
      const base = c.req.path.replace(/\/$/, "");
      return c.html(pageFor(info.title, base));
    })
    .get("/openapi.json", hidden, (c) => {
      // The app with these routes may itself be mounted in another.
      const prefix = c.req.path.slice(0, -join(path, "/openapi.json").length);
      return c.json(toOpenApi(info, routes(), prefix || "/"));
    })
    .get("/docs.js", hidden, (c) => c.body(SCRIPT))
    .get("/docs.css", hidden, (c) => c.body(STYLE));
}

const pageFor = (title: string, base: string) => `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${Bun.escapeHTML(title)}</title>
    <link rel="icon" href="data:,">
    <link rel="stylesheet" href="${Bun.escapeHTML(base)}/docs.css">
    <script type="module" src="${Bun.escapeHTML(base)}/docs.js"></script>
  </head>
  <body><main></main></body>
</html>
`;
