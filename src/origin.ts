import type { RequestReader } from "./request.ts";

/** Which other sites may do something, such as `["https://app.example.com"]`, or `*` for all. */
export type Origins = "*" | readonly string[];

/**
 * Whether a request comes from this site, from one of the others that are allowed, or from no browser at all.
 * Browsers send cookies along with some requests of other sites, and say in these headers whose request it is.
 */
export function isAllowedOrigin(req: RequestReader<any, any>, allowed: Origins = []): boolean {
  const site = req.header("sec-fetch-site");
  if (allowed === "*" || site === "same-origin" || site === "none") return true;
  const origin = req.header("origin");
  // What isn't a browser sends neither, and has no cookies that it doesn't know of.
  if (origin === undefined) return site === undefined;
  if (allowed.includes(origin)) return true;
  if (!URL.canParse(origin)) return false;
  const { host } = new URL(origin);
  if (host === req.host) return true;
  // A proxy may have changed the host. Only old browsers need this, since others say `same-origin` themselves. A page
  // can't make the header up, because browsers ask the server before they send one like that to another site.
  return site === undefined && req["~source"].forwardedHosts?.includes(host) === true;
}
