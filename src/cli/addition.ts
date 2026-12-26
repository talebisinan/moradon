/** Adds a feature to a project that someone else has worked on. */
import { basename, join, resolve } from "node:path";
import type { Change } from "./change.ts";
import {
  hasOtherFramework,
  installPackages,
  readDescription,
  vendorFramework,
  writeDescription,
} from "./packages.ts";
import type { PageKind } from "./pages/page-kind.ts";
import { findPage } from "./pages/pages.ts";
import { type Files, readTemplates } from "./template.ts";
import { UsageError } from "./usage-error.ts";

export interface Addition {
  /** Such as `accounts`. */
  readonly name: string;
  /** Finds out what it adds, for a page of this kind, or only for the server if there is none. */
  readonly parts: (page: PageKind | undefined) => AdditionParts;
}

export interface AdditionParts {
  /** The templates with the files that are new, and with the packages that it needs. */
  readonly templates: readonly string[];
  readonly changes: readonly Change[];
  /** What to tell at the end. */
  readonly next: string;
}

/** Adds something without touching what it can't be sure of. It writes nothing until it knows what to do. */
export async function add(addition: Addition, folder: string): Promise<void> {
  const project = resolve(folder);
  if (!(await Bun.file(join(project, "package.json")).exists())) {
    throw new UsageError(`there is no package.json in ${project}. Run this in the folder of the project`);
  }
  const description = await readDescription(project);
  if (!description.dependencies?.moradon) throw new UsageError(`${project} doesn't use moradon`);
  const name = description.name ?? basename(project);

  const page = await findPage(project);
  const { templates, changes, next } = addition.parts(page);
  const files = await readTemplates(templates, name);
  const packages = JSON.parse(files.get("package.json") ?? "{}").dependencies;
  files.delete("package.json");
  await checkFree(project, files, addition.name);
  const { changed, byHand } = await plan(project, changes);

  const dependencies = { ...packages, ...description.dependencies };
  await writeDescription(project, { ...description, dependencies });
  const isOld = await hasOtherFramework(project);
  if (isOld) await vendorFramework(project);
  await installPackages(project, isOld);
  // Only now, so that this can be run again if a package couldn't be loaded.
  for (const [path, text] of files) await Bun.write(join(project, path), text);
  for (const [path, text] of changed) await Bun.write(join(project, path), text);

  const list = (title: string, paths: readonly string[]) =>
    paths.length > 0 ? `${title}\n${paths.map((path) => `  ${path}`).join("\n")}\n` : "";
  const parts = [
    list("New:", [...files.keys()].sort()),
    list("Changed:", [
      ...changed.keys(),
      "package.json",
      ...(isOld ? ["vendor/ (this version of moradon)"] : []),
    ]),
    ...(byHand.length > 0 ? [`Still to do by hand, since the code there isn't as expected:\n`] : []),
    ...byHand.map(({ path, byHand }, i) => `${i + 1}. ${path}\n\n${byHand.replaceAll("my-app", name)}\n`),
    `${next}\n`,
    "Look at the changes, and then run: bun run check",
  ];
  console.log(`\n${parts.filter((part) => part !== "").join("\n")}`);
}

async function checkFree(project: string, files: Files, name: string): Promise<void> {
  const taken: string[] = [];
  for (const path of files.keys()) if (await Bun.file(join(project, path)).exists()) taken.push(path);
  if (taken.length === 0) return;
  throw new UsageError(
    `nothing was changed, since these files are there already:\n${taken.map((path) => `  ${path}`).join("\n")}\nIf the project has no ${name} yet, move them and try again`,
  );
}

/** Finds out what can be changed, and what is for whoever wrote the code. */
async function plan(project: string, changes: readonly Change[]) {
  const changed = new Map<string, string>();
  const byHand: Change[] = [];
  for (const change of changes) {
    const file = Bun.file(join(project, change.path));
    const text = changed.get(change.path) ?? ((await file.exists()) ? await file.text() : undefined);
    const result = text === undefined ? undefined : change.edit(text);
    if (result === undefined) byHand.push(change);
    else if (result !== text) changed.set(change.path, result);
  }
  return { changed, byHand };
}
