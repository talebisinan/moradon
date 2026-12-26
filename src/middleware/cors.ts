import type { Middleware } from "../middleware.ts";

export interface CorsOptions {
  /** The sites whose pages may read replies, such as `https://example.com`, or `*` for all. */
  readonly origin: "*" | readonly string[];
  readonly methods?: readonly string[];
  /** The headers that requests may have. By default, those that the browser asks for. */
  readonly allowHeaders?: readonly string[];
  readonly exposeHeaders?: readonly string[];
  /** Whether requests may have cookies. The sites have to be listed for that. */
  readonly credentials?: boolean;
  /** For how many seconds a browser may remember all this. */
  readonly maxAge?: number;
}

const DEFAULT_METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"];

/**
 * Lets the pages of other sites use the routes, which includes requests that change something. With `*`, those
 * can't have cookies. Put it before any middleware that may refuse a request.
 */
export function cors(options: CorsOptions): Middleware {
  const { origin, methods = DEFAULT_METHODS, allowHeaders, exposeHeaders, credentials, maxAge } = options;
  if (origin === "*" && credentials) {
    throw new TypeError("credentials need a list of origins, since browsers refuse them for all");
  }

  /** What every reply says, whichever site asks. */
  const setCommon = (headers: Headers, from: string | undefined) => {
    if (origin !== "*") headers.append("vary", "origin");
    if (origin === "*") headers.set("access-control-allow-origin", "*");
    else if (from !== undefined && origin.includes(from)) headers.set("access-control-allow-origin", from);
    if (credentials) headers.set("access-control-allow-credentials", "true");
  };

  return async (c, next) => {
    const from = c.req.header("origin");
    const isPreflight = c.req.method === "OPTIONS" && c.req.header("access-control-request-method");
    if (!isPreflight) {
      const isKnown = origin === "*" ? c.req.header("cookie") === undefined : origin.includes(from ?? "");
      if (isKnown) c.req["~isFromAllowedSite"] = true;
      const reply = await next();
      setCommon(reply.headers, from);
      if (exposeHeaders) reply.headers.set("access-control-expose-headers", exposeHeaders.join(", "));
      return reply;
    }
    const reply = c.body(null, 204);
    setCommon(reply.headers, from);
    reply.headers.set("access-control-allow-methods", methods.join(", "));
    const allowed = allowHeaders?.join(", ") ?? c.req.header("access-control-request-headers");
    if (allowed) reply.headers.set("access-control-allow-headers", allowed);
    if (maxAge !== undefined) reply.headers.set("access-control-max-age", String(maxAge));
    return reply;
  };
}
