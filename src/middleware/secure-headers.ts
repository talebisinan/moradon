import type { Middleware } from "../middleware.ts";

export interface SecureHeadersOptions {
  /** What pages may load, such as `default-src 'self'`. It depends on the site, so there is no default. */
  readonly contentSecurityPolicy?: string;
  /** For how many seconds browsers have to use HTTPS for this site. It can't be taken back before that. */
  readonly httpsOnlySeconds?: number;
}

/** Turns off what browsers allow for the sake of old sites. Every reply over HTTP has these. */
const DEFAULTS: readonly (readonly [string, string])[] = [
  ["x-content-type-options", "nosniff"],
  ["x-frame-options", "SAMEORIGIN"],
  ["referrer-policy", "strict-origin-when-cross-origin"],
  ["cross-origin-opener-policy", "same-origin"],
];

/** Adds the headers that all replies should have, unless a route has set them. */
export function addSecureHeaders(headers: Headers): void {
  for (const [name, value] of DEFAULTS) if (!headers.has(name)) headers.set(name, value);
}

/**
 * Adds headers that depend on the site, to those that all replies have anyway. A header that the route has set
 * stays. To let other sites show pages in frames, use the policy `frame-ancestors https://example.com`.
 */
export function secureHeaders(options: SecureHeadersOptions = {}): Middleware {
  const { contentSecurityPolicy, httpsOnlySeconds } = options;
  const headers: [string, string][] = [];
  if (contentSecurityPolicy) headers.push(["content-security-policy", contentSecurityPolicy]);
  if (httpsOnlySeconds) headers.push(["strict-transport-security", `max-age=${httpsOnlySeconds}`]);
  return async (_, next) => {
    const reply = await next();
    for (const [name, value] of headers) if (!reply.headers.has(name)) reply.headers.set(name, value);
    return reply;
  };
}
