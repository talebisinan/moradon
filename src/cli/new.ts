import { readdir } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { installPackages, vendorFramework } from "./packages.ts";
import type { PageKind } from "./pages/page-kind.ts";
import { servePage } from "./pages/pages.ts";
import { type Files, readTemplates } from "./template.ts";
import { UsageError } from "./usage-error.ts";

export interface ProjectOptions {
  readonly withAccounts: boolean;
  /** Only the server, if there is none. */
  readonly page?: PageKind | undefined;
}

/** Makes a project from the templates, and installs its packages. */
export async function createProject(folder: string, options: ProjectOptions): Promise<void> {
  const path = resolve(folder);
  const name = basename(path);
  if (!/^[a-z0-9][a-z0-9._-]*$/.test(name)) {
    throw new UsageError(`"${name}" can't be the name of a package. Use a-z, 0-9 and -`);
  }
  const existing = await readdir(path).catch(() => []);
  if (existing.some((file) => file !== ".git")) throw new UsageError(`${path} isn't empty`);

  for (const [file, text] of await filesOf(name, options)) await Bun.write(join(path, file), text);
  await vendorFramework(path);
  await installPackages(path);
  console.log(`
Made ${name}. Next:

  cd ${folder}
  bun run dev

Then open http://localhost:3000${options.page ? "" : "/api/docs"}
`);
}

async function filesOf(name: string, { withAccounts, page }: ProjectOptions): Promise<Files> {
  const parts = withAccounts ? ["base", "accounts", "new-accounts"] : ["base"];
  const sides = page ? ["server", page.name] : ["server"];
  const files = await readTemplates(
    sides.flatMap((side) => parts.map((part) => `${side}/${part}`)),
    name,
  );
  if (page) servePage(files, page, { withAccounts });
  return files;
}
