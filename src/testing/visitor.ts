import type { Mountable, Routes } from "../app.ts";
import { type AppClient, client, http } from "../client.ts";

const ORIGIN = "http://localhost";

/** A client that keeps its cookies, as a browser does. */
export type Visitor<R extends Routes> = AppClient<R> & {
  /** Its cookies by name, which a test may change. */
  readonly cookies: Map<string, string>;
};

/**
 * Makes a visitor of an app, which needs no server for that. Each has cookies of its own, so two of them are two
 * people: `const ada = visitor(app)`.
 */
export function visitor<R extends Routes>(
  app: Mountable<never, R> & { fetch(request: Request): Response | Promise<Response> },
): Visitor<R> {
  const cookies = new Map<string, string>();
  const send = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const request = input instanceof Request ? new Request(input, init) : new Request(String(input), init);
    if (cookies.size > 0) {
      request.headers.set("cookie", [...cookies].map(([name, value]) => `${name}=${value}`).join("; "));
    }
    const response = await app.fetch(request);
    for (const line of response.headers.getSetCookie()) {
      const cookie = Bun.Cookie.parse(line);
      if (cookie.maxAge === 0 || cookie.isExpired()) cookies.delete(cookie.name);
      else cookies.set(cookie.name, cookie.value);
    }
    return response;
  };
  return Object.assign(client<Mountable<never, R>>(http(ORIGIN, send as typeof fetch)), { cookies });
}
