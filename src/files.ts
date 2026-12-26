import { join } from "node:path";
import type { BunFile } from "bun";
import type { Context } from "./context.ts";
import { HttpError } from "./errors.ts";
import { projectFolder } from "./packed.ts";
import type { Reply } from "./reply.ts";

export interface FilesOptions {
  /**
   * How long caches may keep the files. By default they ask each time whether a file has changed. For files
   * whose names change with their content, use `public, max-age=31536000, immutable`.
   */
  readonly cacheControl?: string;
}

interface FoundFile {
  readonly file: BunFile;
  readonly etag: string;
}

/**
 * Serves the files of a folder, for a route such as `/assets/*`. A folder in it is served by its `index.html`.
 * Names that start with a dot are left out, except for `.well-known`. Symbolic links are followed.
 */
export function files(folder: string, options: FilesOptions = {}): (c: Context<any, "*">) => Promise<Reply> {
  const { cacheControl = "no-cache" } = options;
  const root = projectFolder(folder);
  return async (c) => {
    const segments = c.req.param("*").split("/");
    const found = segments.every(isPublic) ? await find(join(root, ...segments)) : undefined;
    if (!found) throw new HttpError(404, "not found");
    c.header("etag", found.etag);
    c.header("cache-control", cacheControl);
    const known = c.req.header("if-none-match")?.split(",");
    if (known?.some((etag) => etag.trim() === found.etag)) return c.body(null, 304);
    return c.body(found.file);
  };
}

/** This also keeps `..` out. A slash can only be in a segment if it is percent-encoded twice. */
function isPublic(segment: string): boolean {
  return (!segment.startsWith(".") || segment === ".well-known") && !segment.includes("\0");
}

async function find(path: string): Promise<FoundFile | undefined> {
  const file = Bun.file(path);
  try {
    const stats = await file.stat();
    if (stats.isDirectory()) return await find(join(path, "index.html"));
    if (!stats.isFile()) return undefined;
    return { file, etag: `W/"${stats.size.toString(36)}-${Math.trunc(stats.mtimeMs).toString(36)}"` };
  } catch {
    return undefined;
  }
}
