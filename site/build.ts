/**
 * Makes the website from docs/, examples/ and the front page in this folder: `bun site/build.ts [OUT_FOLDER]`. A link that leads
 * nowhere is an error, so the site can't be published with one.
 */
import { existsSync, readdirSync, rmSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { highlight } from "./highlight.ts";

const ROOT = join(import.meta.dir, "..");
const OUT = Bun.argv[2] ?? join(import.meta.dir, "dist");
const REPOSITORY = "https://github.com/talebisinan/moradon";

const DOCS: readonly (readonly [group: string, names: readonly string[]])[] = [
  ["Start", ["getting-started", "project-structure", "cli"]],
  [
    "Basics",
    [
      "routing",
      "request-response",
      "validation",
      "middleware",
      "error-handling",
      "openapi",
      "typed-client",
      "static-files",
      "testing",
    ],
  ],
  ["Data and users", ["database", "accounts", "sessions", "email"]],
  ["Background and live", ["jobs", "websockets", "threads"]],
  ["Production", ["configuration", "security", "clustering", "deploying", "shared-memory"]],
  ["Reference", ["api", "speed", "limits", "design"]],
];
/** Pages that have moved, for the links to them elsewhere. */
const MOVED: Readonly<Record<string, string>> = {
  structure: "project-structure",
  routes: "routing",
  "live-updates": "websockets",
  pages: "static-files",
  client: "typed-client",
  tests: "testing",
  protection: "security",
  "settings-and-logs": "configuration",
  processes: "clustering",
};
/** The code on the front page, by the name of its file in `front/`, and what the page calls that. */
const FRONT_CODE: Readonly<Record<string, string>> = {
  routes: "app.ts",
  client: "client.ts",
  database: "orders.ts",
  accounts: "app.ts",
  jobs: "app.ts",
  live: "app.ts",
};
const EXAMPLES = ["hello", "notes", "shop", "links", "bookings", "monitor", "chat"];

interface Page {
  /** From the root of the repository. */
  readonly source: string;
  readonly out: string;
  readonly group: string;
  /** The folder of an example, whose files the page shows. */
  readonly folder?: string;
}

const pages: readonly Page[] = [
  { source: "site/front.html", out: "index.html", group: "" },
  ...DOCS.flatMap(([group, names]) =>
    names.map((name) => ({ source: `docs/${name}.md`, out: `${name}.html`, group })),
  ),
  { source: "examples/README.md", out: "examples.html", group: "Examples" },
  ...EXAMPLES.map((name) => ({
    source: `examples/${name}/README.md`,
    out: `example-${name}.html`,
    group: "Examples",
    folder: `examples/${name}`,
  })),
];

const toHtml = (text: string) =>
  text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const fromHtml = (html: string) =>
  html.replace(
    /&(amp|lt|gt|quot|#39);/g,
    (_, name) => ({ amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'" })[name as string]!,
  );
const plain = (html: string) => fromHtml(html.replace(/<[^>]+>/g, ""));
const read = (path: string) => Bun.file(join(ROOT, path)).text();
const idOf = (path: string) => `file-${path.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}`;

/** The files of an example in the order to read them: the app first, its tests last. */
function filesOf(folder: string): string[] {
  const rank = (path: string) =>
    path.endsWith(".test.ts")
      ? 3
      : path.endsWith(".sql")
        ? 2
        : path.includes("/") || path.startsWith("page.")
          ? 1
          : 0;
  return readdirSync(join(ROOT, folder), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.(ts|tsx|sql|html|css)$/.test(entry.name))
    .map((entry) => join(entry.parentPath, entry.name).slice(join(ROOT, folder).length + 1))
    .sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

const problems: string[] = [];
const anchors = new Map<string, Set<string>>();
const wanted: { readonly from: string; readonly out: string; readonly anchor: string }[] = [];

/** Where a link in the repository leads on the site, or on GitHub if the site doesn't have it. */
function resolveLink(page: Page, href: string): string {
  if (/^(https?|mailto):/.test(href)) return href;
  const [path = "", anchor = ""] = href.split("#");
  const target = path === "" ? page.source : normalize(join(dirname(page.source), path)).replace(/\/$/, "");
  const link = (out: string, to = anchor) => {
    if (to) wanted.push({ from: page.source, out, anchor: to });
    return `${out}${to && `#${to}`}`;
  };
  if (target === "docs/README.md" || target === "README.md") return link("getting-started.html");
  const other = pages.find(
    ({ source, folder }) =>
      source === target || folder === target || (target === "examples" && source === "examples/README.md"),
  );
  if (other) return link(other.out);
  const example = pages.find(({ folder }) => folder && target.startsWith(`${folder}/`));
  if (example && filesOf(example.folder!).includes(target.slice(example.folder!.length + 1))) {
    return link(example.out, idOf(target.slice(example.folder!.length + 1)));
  }
  if (!existsSync(join(ROOT, target))) problems.push(`${page.source}: there is no ${href}`);
  return `${REPOSITORY}/blob/main/${target}${anchor && `#${anchor}`}`;
}

/** Code, under the name of its file if there is one. */
const codeBlock = (code: string, language: string, name?: string) =>
  `<div class="code">${name ? `<p class="file">${toHtml(name)}</p>` : ""}<pre tabindex="0"><code>${highlight(code.trimEnd(), language)}</code></pre></div>`;

/** Takes a comment such as `// app.ts` off the first line, since the name stands above the code. */
function namedBlock(code: string, language: string): string {
  const [comment, name] =
    /^(?:\/\/|--|<!--) ([\w./-]+\.(?:tsx?|sql|html))(?:: .*)?(?: -->)?\n/.exec(code) ?? [];
  return comment ? codeBlock(code.slice(comment.length), language, name) : codeBlock(code, language);
}

function render(page: Page, markdown: string): string {
  return Bun.markdown
    .html(markdown, { headings: { ids: true } })
    .replace(/<pre><code(?: class="language-(\w+)")?>([\s\S]*?)<\/code><\/pre>/g, (_, language = "", code) =>
      namedBlock(fromHtml(code), language),
    )
    .replace(/<table>[\s\S]*?<\/table>/g, (table) => `<div class="table" tabindex="0">${table}</div>`)
    .replace(/<a href="([^"]*)"/g, (_, href) => `<a href="${toHtml(resolveLink(page, fromHtml(href)))}"`)
    .replace(
      /<h([234]) id="([^"]+)">([\s\S]*?)<\/h\1>/g,
      (_, level, id, text) => `<h${level} id="${id}"><a class="anchor" href="#${id}">${text}</a></h${level}>`,
    );
}

async function filesSection(folder: string): Promise<string> {
  const files = filesOf(folder);
  const parts = await Promise.all(
    files.map(async (path) => {
      const language = path.split(".").at(-1)!;
      return `<h3 id="${idOf(path)}"><a class="anchor" href="#${idOf(path)}"><code>${path}</code></a></h3>${codeBlock(await read(`${folder}/${path}`), language)}`;
    }),
  );
  const list = files.map((path) => `<li><a href="#${idOf(path)}"><code>${path}</code></a></li>`).join("");
  return `<h2 id="all-files"><a class="anchor" href="#all-files">All files</a></h2>
    <p>This is the complete app. The <a href="${REPOSITORY}/tree/main/${folder}">folder on GitHub</a> has the same files.</p>
    <ul class="files">${list}</ul>${parts.join("")}`;
}

const SUMMARY =
  "A TypeScript web framework for Bun with validation, a typed client, SQL, user accounts, background jobs and WebSockets.";

/** The front page, with its code put in. That is in files of its own so that its types are checked. */
async function front(): Promise<string> {
  const codes: Record<string, string> = {
    install: codeBlock("bun add git+https://github.com/talebisinan/moradon.git zod", "sh"),
  };
  for (const [name, title] of Object.entries(FRONT_CODE)) {
    const code = (await read(`site/front/${name}.ts`)).replace("./routes.ts", "./app.ts");
    codes[name] = codeBlock(code, "ts", title);
  }
  return fill(await read("site/front.html"), codes);
}

/** Puts values in the places that are marked like `{{title}}`. */
function fill(template: string, values: Readonly<Record<string, string>>): string {
  return template.replace(
    /\{\{(\w+)\}\}/g,
    (_, name) => values[name] ?? String(problems.push(`no value for ${name}`)),
  );
}

interface Built extends Page {
  readonly title: string;
  readonly summary: string;
  readonly body: string;
}

const built: Built[] = await Promise.all(
  pages.map(async (page) => {
    if (page.out === "index.html")
      return { ...page, title: "Moradon", summary: SUMMARY, body: await front() };
    const markdown = await read(page.source);
    const html = render(page, markdown);
    const title = plain(/<h1[^>]*>([\s\S]*?)<\/h1>/.exec(html)?.[1] ?? page.source);
    const summary = plain(/<p>([\s\S]*?)<\/p>/.exec(html)?.[1] ?? "");
    return { ...page, title, summary, body: html + (page.folder ? await filesSection(page.folder) : "") };
  }),
);

const groups = [...DOCS.map(([group]) => group), "Examples"];
const inGroup = (group: string) => built.filter((page) => page.group === group);

const navigation = (current: Built) =>
  groups
    .map((group) => {
      const links = inGroup(group).map(({ out, title }) => {
        const label = out === "examples.html" ? "Overview" : title;
        return `<li><a href="${out}"${out === current.out ? ' aria-current="page"' : ""}>${toHtml(label)}</a></li>`;
      });
      return `<h2>${group}</h2><ul>${links.join("")}</ul>`;
    })
    .join("");

/** What is on a page, for a menu beside it. Short pages have none. */
function contents({ body, folder }: Built): string {
  const headings = [...body.matchAll(/<h([23]) id="([^"]+)">([\s\S]*?)<\/h\1>/g)]
    // The files of an example have a list of their own.
    .filter(([, level]) => level === "2" || !folder)
    .map(
      ([, level, id, text]) => `<li class="level-${level}"><a href="#${id}">${toHtml(plain(text!))}</a></li>`,
    );
  if (headings.length < 3) return "";
  return `<aside aria-labelledby="contents"><h2 id="contents">On this page</h2><ul>${headings.join("")}</ul></aside>`;
}

const layout = await Bun.file(join(import.meta.dir, "layout.html")).text();

function pageOf(page: Built, index: number): string {
  const isFront = page.out === "index.html";
  const next = built[index + 1];
  const previous = index > 1 ? built[index - 1] : undefined;
  const turn = (kind: string, label: string, to: Built | undefined) =>
    to && !isFront
      ? `<a class="${kind}" href="${to.out}"><small>${label}</small>${toHtml(to.title)}</a>`
      : "";
  const values: Record<string, string> = {
    title: isFront ? "Moradon: a TypeScript web framework for Bun" : `${toHtml(page.title)} · Moradon`,
    description: toHtml(page.summary.slice(0, 200)),
    navigation: navigation(page),
    body: page.body,
    contents: isFront ? "" : contents(page),
    group: page.group ? `<p class="group">${page.group}</p>` : "",
    kind: isFront ? "front" : "guide",
    repository: REPOSITORY,
    source: `${REPOSITORY}/blob/main/${page.source}`,
    previous: turn("previous", "Previous", previous),
    next: turn("next", "Next", next),
  };
  return fill(layout, values);
}

const outputs = built.map((page, index) => ({ page, html: pageOf(page, index) }));
for (const { page, html } of outputs) {
  const ids = [...html.matchAll(/ id="([^"]+)"/g)].map(([, id]) => id!);
  anchors.set(page.out, new Set(ids));
  for (const id of new Set(ids)) {
    if (ids.filter((other) => other === id).length > 1)
      problems.push(`${page.source}: #${id} is there twice`);
  }
}
for (const { from, out, anchor } of wanted) {
  if (!anchors.get(out)?.has(anchor)) problems.push(`${from}: ${out} has no #${anchor}`);
}
for (const name of readdirSync(join(ROOT, "docs"))) {
  const isThere = name === "README.md" || pages.some(({ source }) => source === `docs/${name}`);
  if (name.endsWith(".md") && !isThere) problems.push(`docs/${name} isn't on the site. Add it to DOCS`);
}
if (problems.length > 0) {
  console.error([...new Set(problems)].join("\n"));
  process.exit(1);
}

/** For the search: each page, and each of its headings with the text below it. */
const entries = built
  .filter(({ out }) => out !== "index.html")
  .flatMap(({ out, title, body }) =>
    body.split(/(?=<h[234] id=")/).map((part) => {
      const [heading = "", id, name] = /^<h[234] id="([^"]+)">([\s\S]*?)<\/h[234]>/.exec(part) ?? [];
      const text = plain(
        part
          .slice(heading.length)
          .replace(/<h1[\s\S]*?<\/h1>/, "")
          .replace(/<\/(?:p|li|td|th|pre)>/g, " "),
      );
      return {
        page: title,
        title: name ? plain(name) : title,
        href: id ? `${out}#${id}` : out,
        text: text.replace(/\s+/g, " ").trim(),
      };
    }),
  );

const movedPage = (to: string) =>
  `<!doctype html><meta charset="utf-8"><title>This page has moved</title><link rel="canonical" href="${to}"><meta http-equiv="refresh" content="0; url=${to}"><a href="${to}">This page has moved</a>`;

rmSync(OUT, { recursive: true, force: true });
await Promise.all([
  ...outputs.map(({ page, html }) => Bun.write(join(OUT, page.out), html)),
  ...["style.css", "script.js"].map((name) =>
    Bun.write(join(OUT, name), Bun.file(join(import.meta.dir, name))),
  ),
  ...Object.entries(MOVED).map(([from, to]) => Bun.write(join(OUT, `${from}.html`), movedPage(`${to}.html`))),
  Bun.write(join(OUT, "search.json"), JSON.stringify(entries)),
]);
console.log(`${outputs.length} pages in ${OUT}`);
