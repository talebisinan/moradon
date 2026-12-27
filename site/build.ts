/**
 * Makes the website from README.md, docs/ and examples/: `bun site/build.ts [OUT_FOLDER]`. A link that leads
 * nowhere is an error, so the site can't be published with one.
 */
import { existsSync, readdirSync, rmSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { highlight } from "./highlight.ts";

const ROOT = join(import.meta.dir, "..");
const OUT = Bun.argv[2] ?? join(import.meta.dir, "dist");
const REPOSITORY = "https://github.com/talebisinan/moradon";

const DOCS: readonly (readonly [group: string, names: readonly string[]])[] = [
  ["Start", ["getting-started", "structure"]],
  [
    "Guides",
    ["routes", "database", "accounts", "jobs", "live-updates", "pages", "client", "tests", "protection"],
  ],
  ["In production", ["settings-and-logs", "processes", "threads", "deploying", "shared-memory"]],
  ["Background", ["design", "speed", "limits"]],
];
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
  { source: "README.md", out: "index.html", group: "" },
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
  if (target === "docs/README.md") return link("index.html", "all-guides");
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

const codeBlock = (code: string, language: string) =>
  `<div class="code"><pre tabindex="0"><code>${highlight(code.trimEnd(), language)}</code></pre></div>`;

function render(page: Page, markdown: string): string {
  return Bun.markdown
    .html(markdown, { headings: { ids: true } })
    .replace(/<pre><code(?: class="language-(\w+)")?>([\s\S]*?)<\/code><\/pre>/g, (_, language = "", code) =>
      codeBlock(fromHtml(code), language),
    )
    .replace(/<table>[\s\S]*?<\/table>/g, (table) => `<div class="table" tabindex="0">${table}</div>`)
    .replace(/<a href="([^"]*)"/g, (_, href) => `<a href="${toHtml(resolveLink(page, fromHtml(href)))}"`)
    .replace(
      /<h([23]) id="([^"]+)">([\s\S]*?)<\/h\1>/g,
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

interface Built extends Page {
  readonly title: string;
  readonly summary: string;
  readonly body: string;
}

const built: Built[] = await Promise.all(
  pages.map(async (page) => {
    const markdown = await read(page.source);
    const html = render(page, markdown);
    const title = plain(/<h1[^>]*>([\s\S]*?)<\/h1>/.exec(html)?.[1] ?? page.source);
    const summary = plain(/<p>([\s\S]*?)<\/p>/.exec(html)?.[1] ?? "");
    return { ...page, title, summary, body: html + (page.folder ? await filesSection(page.folder) : "") };
  }),
);

const groups = ["Start", "Examples", ...DOCS.map(([group]) => group).filter((group) => group !== "Start")];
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

/** Leaves out a heading and what follows it, up to the next one. */
function withoutSection(html: string, id: string): string {
  const start = html.indexOf(`<h2 id="${id}">`);
  if (start < 0) {
    problems.push(`README.md has no #${id}, which the front page leaves out`);
    return html;
  }
  const end = html.indexOf("<h2 ", start + 1);
  return html.slice(0, start) + (end < 0 ? "" : html.slice(end));
}

/** The front page: what Moradon is with the first example beside it, then the rest of the README, then all guides. */
function front({ body }: Built): string {
  const tagline = /<\/h1>\s*<p>([\s\S]*?)<\/p>\s*<p>([\s\S]*?)<\/p>/.exec(body)!;
  const code = /<h2 id="example">[\s\S]*?<\/h2>\s*(<div class="code">[\s\S]*?<\/div>)/.exec(body)!;
  // The menu and the end of the page have what these say.
  const rest = ["learn-more", "contributing", "license"].reduce(
    withoutSection,
    body.slice(tagline.index + tagline[0].length).replace(code[0], () => ""),
  );
  const guides = groups
    .map((group) => {
      const items = inGroup(group)
        .filter(({ out }) => out !== "examples.html")
        .map(({ out, title }) => `<li><a href="${out}">${toHtml(title)}</a></li>`);
      return `<section><h3>${group}</h3><ul>${items.join("")}</ul></section>`;
    })
    .join("");
  return `<div class="hero"><div><h1>Moradon</h1><p class="lead">${tagline[1]}</p><p>${tagline[2]}</p>
    <p class="actions"><a class="button" href="getting-started.html">Get started</a> <a class="button quiet" href="examples.html">See the examples</a></p></div>${code[1]}</div>
    ${rest}
    <h2 id="all-guides"><a class="anchor" href="#all-guides">All guides</a></h2><div class="guides">${guides}</div>
    <p>Moradon is free to use under the <a href="${REPOSITORY}/blob/main/LICENSE">MIT license</a>. To change it, see <a href="${REPOSITORY}/blob/main/CONTRIBUTING.md">Working on Moradon</a>.</p>`;
}

const layout = await Bun.file(join(import.meta.dir, "layout.html")).text();

function pageOf(page: Built, index: number): string {
  const isFront = page.out === "index.html";
  const next = built[index + 1];
  const values: Record<string, string> = {
    title: isFront ? "Moradon: a TypeScript web framework for Bun" : `${toHtml(page.title)} · Moradon`,
    description: toHtml(page.summary.slice(0, 200)),
    navigation: navigation(page),
    body: isFront ? front(page) : page.body,
    kind: isFront ? "front" : "guide",
    repository: REPOSITORY,
    source: `${REPOSITORY}/blob/main/${page.source}`,
    next: next && !isFront ? `<a class="next" href="${next.out}">Next: ${toHtml(next.title)}</a>` : "",
  };
  return layout.replace(
    /\{\{(\w+)\}\}/g,
    (_, name) => values[name] ?? String(problems.push(`no value for ${name}`)),
  );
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

/** For the search: each page and each of its headings. */
const entries = built.flatMap(({ out, title, body }) => [
  { page: title, title, href: out },
  ...[...body.matchAll(/<h[23] id="([^"]+)">([\s\S]*?)<\/h[23]>/g)].map(([, id, text]) => ({
    page: title,
    title: plain(text!),
    href: `${out}#${id}`,
  })),
]);

rmSync(OUT, { recursive: true, force: true });
await Promise.all([
  ...outputs.map(({ page, html }) => Bun.write(join(OUT, page.out), html)),
  ...["style.css", "script.js"].map((name) =>
    Bun.write(join(OUT, name), Bun.file(join(import.meta.dir, name))),
  ),
  Bun.write(join(OUT, "search.json"), JSON.stringify(entries)),
]);
console.log(`${outputs.length} pages in ${OUT}`);
