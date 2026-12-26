/** The files that projects start from, and the framework's own package. */
import { basename, dirname, join, resolve } from "node:path";

export const PACKAGE = resolve(import.meta.dir, "../..");

/** npm leaves out some files of a package by their names, so in a template they have others. */
const RENAMED: Readonly<Record<string, string>> = { gitignore: ".gitignore", "env.example": ".env.example" };

/** Those that a template only adds to, since others have a say in them too. */
const MERGED: ReadonlySet<string> = new Set(["package.json", "tsconfig.json"]);

const PLACEHOLDER = "my-app";

/** Texts by where they go in a project. */
export type Files = Map<string, string>;

/**
 * Reads templates, which are folders in `templates/`, for a project with this name. The files of a later one
 * replace those of an earlier one, but what is in a `package.json` or `tsconfig.json` is added.
 */
export async function readTemplates(folders: readonly string[], name: string): Promise<Files> {
  const files: Files = new Map();
  for (const folder of folders) {
    const root = join(PACKAGE, "templates", folder);
    for (const file of (await Array.fromAsync(new Bun.Glob("**/*").scan({ cwd: root, dot: true }))).sort()) {
      const path = join(dirname(file), RENAMED[basename(file)] ?? basename(file));
      const text = (await Bun.file(join(root, file)).text()).replaceAll(PLACEHOLDER, name);
      const earlier = MERGED.has(path) ? files.get(path) : undefined;
      files.set(path, earlier === undefined ? text : mergeJson(earlier, text));
    }
  }
  return files;
}

function mergeJson(earlier: string, later: string): string {
  return `${JSON.stringify(merge(JSON.parse(earlier), JSON.parse(later)), undefined, 2)}\n`;
}

function merge(earlier: unknown, later: unknown): unknown {
  if (!isObject(earlier) || !isObject(later)) return later;
  const merged = { ...earlier };
  for (const [key, value] of Object.entries(later)) merged[key] = merge(earlier[key], value);
  return merged;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
