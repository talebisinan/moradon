# Limitations

What Moradon doesn't do, and what to know before you choose it.

## Status

- Version 0.1.0. The API can still change between versions.
- It isn't on npm yet. [Install it from GitHub](getting-started.md#1-install).
- It only runs on Bun, not on Node.js or Deno.
- Clustering has only been tested on Linux.

## Not included

- An ORM. You write SQL, or [share a connection with an ORM](database.md#use-an-existing-connection).
- Logging in with Google and similar services, and two-factor authentication.
- Range requests for [static files](static-files.md). Safari needs them to play videos, so serve videos from somewhere else.

## Things that may surprise you

- **Several machines need PostgreSQL.** Without `PostgresBus` and `SqlRateLimits`, channels and rate limits only cover [one machine](clustering.md#several-machines).
- **With `cacheSeconds`, a logout can take a moment.** A request sent right after it can still succeed in another process. It's off by default. See [Accounts](accounts.md#save-a-query-per-request).
- **Two requests that change the same session at once** overwrite each other. The later one wins.
- **Old browsers behind a proxy** that changes the `Host` header can be refused as another site. Have the proxy pass on the original `Host`.
- **If the main process gets `SIGKILL` while a worker hangs**, that worker stays and keeps the port. Kill it by hand.
- **Shared memory** needs Linux, and messages can have up to 1 MiB. Anyone who can open its file can call [every route](shared-memory.md#set-it-up).
