/** The kinds of pages that there are, and how one gets into a project. */
import { join } from "node:path";
import { addImport, allOf, type Edit, replaceOnce } from "../edit.ts";
import { readDescription } from "../packages.ts";
import type { Files } from "../template.ts";
import { UsageError } from "../usage-error.ts";
import type { PageKind } from "./page-kind.ts";
import { REACT } from "./react.ts";

const KINDS: ReadonlyMap<string, PageKind> = new Map([REACT].map((kind) => [kind.name, kind]));

const ENTRY = "src/page/index.html";

export function pageKind(name: string): PageKind {
  const kind = KINDS.get(name);
  if (kind) return kind;
  throw new UsageError(`there is no page "${name}". These are there: ${[...KINDS.keys()].join(", ")}`);
}

/** Finds the page of a project, if it has one of a kind that is known here. */
export async function findPage(project: string): Promise<PageKind | undefined> {
  if (!(await Bun.file(join(project, ENTRY)).exists())) return undefined;
  const { dependencies = {} } = await readDescription(project);
  return [...KINDS.values()].find(({ dependency }) => dependency in dependencies);
}

/** Has the files of a new project serve the page, and say so. */
export function servePage(files: Files, page: PageKind, options: { readonly withAccounts: boolean }): void {
  const { withAccounts } = options;
  change(files, "src/create-app.ts", serving(withAccounts ? "/*" : "/"));
  if (withAccounts) change(files, "src/create-app.ts", KEEP_DOCS_PRIVATE);
  change(files, "README.md", describing(page, withAccounts));
  change(files, "Dockerfile", BUILD_AHEAD);
}

const serving = (path: string): Edit =>
  allOf(
    addImport('import page from "./page/index.html";'),
    replaceOnce(/^( +)\.get\("\/health"/m, (line, indent) => `${indent}.page("${path}", page)\n${line}`),
  );

/** Then the app doesn't build its page whenever it starts. */
const BUILD_AHEAD: Edit = replaceOnce(
  /^COPY \. \.$/m,
  (line) => `${line}\nRUN bun run moradon build --pages`,
);

/** With a page to log in, the list of routes can be for those who have. */
const KEEP_DOCS_PRIVATE: Edit = allOf(
  replaceOnce(/^ +\/\/ Anyone can see the list of routes.*\n/m, () => ""),
  replaceOnce(
    /^( +\.docs\(.+\)\n)( +\.use\(accounts\.required\)\n)( +\.route\(.+\));$/m,
    (_, docs, use, notes) => `${use}${notes}\n${docs.trimEnd()};`,
  ),
);

const describing = (page: PageKind, withAccounts: boolean): Edit =>
  allOf(
    replaceOnce(/localhost:3000\/api\/docs, and again/, () => "localhost:3000, and again"),
    replaceOnce(
      /^\| `deploy\/`.+$/m,
      (line) =>
        `${row(`The page, in ${page.title}${withAccounts ? ". `accounts/` has the forms" : ""}`)}\n${line}`,
    ),
    withAccounts
      ? replaceOnce(
          / Sign up there with any address\.[\s\S]+?\n\n\*\*Links in emails open.+\n/,
          () => `

To try it, sign up with any address. There is no server for email yet, so \`bun run dev\` prints the email with the link in the terminal.
`,
        )
      : (text) => text,
  );

/** As wide as the table of the README. */
const row = (what: string) => `| ${"`src/page/`".padEnd(19)} | ${what.padEnd(77)} |`;

function change(files: Files, path: string, edit: Edit): void {
  const text = edit(files.get(path) ?? "");
  // The templates are ours, so this is a mistake here.
  if (text === undefined) throw new Error(`${path} of the template isn't as expected`);
  files.set(path, text);
}
