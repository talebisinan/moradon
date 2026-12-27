# Security

Moradon turns on basic protection by default. This page lists what is on, and what you add yourself.

| Protection | On by default |
| --- | --- |
| [Requests from other sites](#requests-from-other-sites) are refused (CSRF) | Yes |
| [Security headers](#security-headers) | Yes, except for the content security policy |
| [Timeouts](#timeouts) | Yes, 30 seconds |
| [Request size limit](#request-size) | Yes, 10 MiB |
| [Rate limiting](#rate-limiting) | No |

## Requests from other sites

Browsers send your users' cookies with every request to your site, even if another site's page makes it. Without protection, a malicious page could submit a form as your user. This attack is called CSRF.

Moradon answers such requests with a `403`, unless they are `GET`, `HEAD` or `OPTIONS` requests. So **never change data in a `GET` route**, because those aren't protected.

Programs that aren't browsers, such as `curl` or other servers, aren't affected.

**Don't change data in middleware either.** Moradon checks for other sites after all middleware has run, because one of them, [`cors`](#cors), can allow a site. Your middleware has therefore already run when the request is refused.

## CORS

To let pages of another site call your API, list that site:

```ts
import { App, cors } from "moradon";

new App()
  .use(cors({ origin: ["https://app.example.com"] }))
  .get("/orders", listOrders);
```

Add `cors` before middleware that can reject a request, such as a login check. Otherwise the browser gets the rejection without the CORS headers and hides it from your frontend.

| Option | Default | What it does |
| --- | --- | --- |
| `origin` | required | A list of sites, or `"*"` for all |
| `credentials` | `false` | Allows cookies. This needs a list of sites, because browsers refuse it with `"*"` |
| `methods` | `GET`, `HEAD`, `POST`, `PUT`, `PATCH`, `DELETE` | Allowed methods |
| `allowHeaders` | the requested ones | Allowed request headers |
| `exposeHeaders` | none | Response headers that the page's scripts can read |
| `maxAge` | none | Seconds that the browser can remember the answer |

With `origin: "*"`, requests that change data are refused if they have cookies.

## Rate limiting

```ts
// app.ts
import { App, rateLimit } from "moradon";

export default new App()
  .use(rateLimit({ name: "messages", limit: 2, windowSeconds: 60 }))
  .post("/messages", (c) => c.text("sent", 201));
```

Each client can send 2 requests per minute. Further ones get a `429` with a `Retry-After` header. To limit only some routes, [mount them as an app of their own](middleware.md#use-it-for-some-routes-only).

| Option | Default | What it does |
| --- | --- | --- |
| `name` | required | Identifies the limit. Limits with the same name count together |
| `limit` | required | Requests per window |
| `windowSeconds` | required | Length of the window |
| `key` | client's IP address | What to count by, such as `(c) => c.get("user").id`. IPv6 addresses are grouped by network, because one client can have many |
| `store` | shared by all [workers](clustering.md) | Where to count. For several machines, use [`new SqlRateLimits(database)`](clustering.md#several-machines) |

## Behind a proxy

If a proxy such as Caddy, nginx or a load balancer is in front of your app, every request seems to come from the proxy's address, and all users share one rate limit. Tell `serve` how many proxies there are, and it reads the client's address from `X-Forwarded-For`:

```ts
await serve(app, { proxies: 1 });
```

Don't set this without a proxy. Clients could then send any address in that header and avoid your limits.

With `proxies` set, Moradon also reads `X-Forwarded-Host`. Some proxies replace the `Host` header with an internal name. Old browsers don't say whether a request comes from [your own site](#requests-from-other-sites), so Moradon compares their `Origin` header with the host, and needs the original one. Have such a proxy send `X-Forwarded-Host`, or pass on `Host` unchanged.

## Security headers

Every response has these headers. The only exception is [pages](static-files.md#pages) of an app that you run with `serve(app)`, because Bun then serves them without Moradon:

| Header | Value | Prevents |
| --- | --- | --- |
| `X-Content-Type-Options` | `nosniff` | Browsers running a file as another type |
| `X-Frame-Options` | `SAMEORIGIN` | Other sites showing yours in a frame |
| `Referrer-Policy` | `strict-origin-when-cross-origin` | Full URLs being sent to other sites |
| `Cross-Origin-Opener-Policy` | `same-origin` | Other sites controlling your window |

Two more depend on your site, so you add them yourself:

```ts
import { App, secureHeaders } from "moradon";

new App().use(
  secureHeaders({
    contentSecurityPolicy: "default-src 'self'", // which scripts and styles pages can load
    httpsOnlySeconds: 31_536_000,                // browsers use only HTTPS for a year
  }),
);
```

Be careful with `httpsOnlySeconds`. Browsers remember it, so you can't go back to HTTP during that time. A header that a route sets itself isn't replaced.

## Timeouts

A request that isn't answered after 30 seconds gets a `503`. Change that for all routes, or for the routes after a `timeout`:

```ts
await serve(app, { requestSeconds: 10 });

new App().use(timeout(120)).get("/report", makeReport);
```

`0` means no limit. WebSockets and event streams aren't limited. JavaScript can't stop a running function, so the handler continues after the timeout, but its result is dropped. See [Stop work when the client leaves](request-response.md#stop-work-when-the-client-leaves) for how to end its outgoing requests.

## Request size

Bodies larger than 10 MiB are refused. Change that with `serve(app, { maxBodyBytes: 50 * 1024 * 1024 })`.
