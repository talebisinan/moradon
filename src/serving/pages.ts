import { join, relative } from "node:path";
import type { HTMLBundle } from "bun";
import { log } from "../log.ts";
import { accepts } from "../middleware/compress.ts";
import { addSecureHeaders } from "../middleware/secure-headers.ts";
import { packedApp } from "../packed.ts";
import { pathOf } from "../request.ts";
import {
  ASSETS_PATH,
  type BuiltPages,
  COMPRESSED,
  copyAssets,
  PAGES_FOLDER,
  readBuiltPages,
} from "./built-pages.ts";

type PageRoutes = Record<string, Response | ((request: Request) => Promise<Response>)>;

/**
 * Serves pages for production, with what they load in a folder that all processes share. `Bun.serve` alone
 * wouldn't do for several processes: it bundles a page when it is first asked for, and until then doesn't know
 * the files that another process has told a browser to load. In the folder, the files of the version before a
 * reload also stay for the browsers that have its pages open.
 */
export async function servePages(
  pages: Readonly<Record<string, HTMLBundle>>,
  folder: string,
): Promise<PageRoutes> {
  const entries = Object.entries(pages);
  if (entries.length === 0) return {};
  const files = [...new Set(entries.map(([, { index }]) => index))];
  const { pages: htmlOf } = await findPages(files, folder);
  const routes = entries.map(([path, { index }]) => [path, pageReply(htmlOf[nameOf(index)]!)] as const);
  return { ...Object.fromEntries(routes), [`${ASSETS_PATH}*`]: serveAsset(folder) };
}

const nameOf = (file: string) => relative(process.cwd(), file);

/** Takes the pages that `moradon build` has made, or builds them now. */
async function findPages(files: readonly string[], folder: string): Promise<BuiltPages> {
  const source = packedApp()?.pages ?? PAGES_FOLDER;
  const built = await readBuiltPages(source);
  if (built && files.every((file) => nameOf(file) in built.pages)) {
    if (packedApp() || (await (await loadBuilder()).isCurrent(built))) {
      await copyAssets(source, folder);
      return built;
    }
    log.warn(`the pages in ${PAGES_FOLDER} are of another version, so they are built again`);
  }
  return (await loadBuilder()).buildPages(files, folder);
}

/** Loaded only if it is needed. `moradon build` leaves it out, and with it the bundler of Bun. */
const loadBuilder = () => import("./page-builder.ts");

function pageReply(html: string): Response {
  const headers = new Headers({ "content-type": "text/html; charset=utf-8", "cache-control": "no-cache" });
  addSecureHeaders(headers);
  return new Response(html, { headers });
}

function serveAsset(folder: string): (request: Request) => Promise<Response> {
  return async (request) => {
    const name = pathOf(request).slice(ASSETS_PATH.length);
    const file = Bun.file(join(folder, name));
    if (!/^[\w-][\w.-]*$/.test(name) || !(await file.exists())) {
      return Response.json({ error: "not found" }, { status: 404 });
    }
    const headers: Record<string, string> = {
      // The name has a hash of the content.
      "cache-control": "public, max-age=31536000, immutable",
      "content-type": file.type,
    };
    const smaller = Bun.file(join(folder, name + COMPRESSED));
    if (!(await smaller.exists())) return new Response(file, { headers });
    headers.vary = "accept-encoding";
    if (!accepts(request.headers.get("accept-encoding") ?? undefined, "br")) {
      return new Response(file, { headers });
    }
    headers["content-encoding"] = "br";
    return new Response(smaller, { headers });
  };
}
