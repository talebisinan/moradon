# Limitations

What Moradon doesn't do, and what to know before you choose it.

## Status

- Version 0.1.1. The API can still change between versions.
- It isn't on npm yet. [Install it from GitHub](getting-started.md#1-install).
- It only runs on Bun, not on Node.js or Deno.
- Clustering has only been tested on Linux.

## Not included

- An ORM. You write SQL, or [share a connection with an ORM](database.md#use-an-existing-connection).
- Logging in with Google and similar services, and two-factor authentication.
- Range requests for [static files](static-files.md). Safari needs them to play videos, so serve videos from somewhere else.

## Things that may surprise you

- **Several machines need PostgreSQL.** Without `PostgresBus` and `SqlRateLimits`, channels and rate limits only cover [one machine](clustering.md#several-machines).
- **With `cacheSeconds`, a logout takes effect later on other machines.** On the same machine it counts once the reply arrives, unless you use a `PostgresBus`, which takes a moment. It's off by default. See [Accounts](accounts.md#save-a-query-per-request).
- **Two requests that replace the data of a session at once** overwrite each other. Pass a function to `update` to [keep both changes](sessions.md#requests-at-the-same-time).
- **Old browsers behind a proxy** that changes the `Host` header are refused as another site, unless the proxy sends `X-Forwarded-Host` and [`proxies`](security.md#behind-a-proxy) is set.
- **Shared memory** needs Linux, and messages can have up to 1 MiB. Anyone who can open its file can call [every route](shared-memory.md#set-it-up).
