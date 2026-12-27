# Link shortener

It makes short links, counts how often they are followed, and removes old ones at night. It shows a limit for some routes only, and work that runs on a schedule.

## Run it

From the root of the repository, after `bun install`:

```sh
bun src/cli/main.ts dev examples/links/main.ts
```

In another terminal:

```sh
curl -H "content-type: application/json" \
  -d '{"url":"https://bun.com/docs"}' \
  http://localhost:3000/links
```

The answer has a `code`. Open `http://localhost:3000/` with that code behind it, and you get to the long address. `http://localhost:3000/links/` with the code shows the clicks.

## How it works

### A limit for making links

Making links is limited to 20 a minute for each client. Following them isn't. Middleware runs for all routes after it, so [`create-app.ts`](create-app.ts) puts the limited routes in an app of their own, and mounts that at `/links`.

The limit counts by the client's address. If the app runs behind a proxy, tell `serve` so with `proxies: 1`, or all clients share one limit.

### Counting clicks

`follow` in [`links.ts`](links.ts) reads the address and counts the click in one `UPDATE … RETURNING`. Reading the number first and then writing it back would lose clicks that come at the same moment.

The redirect is a 302 with `cache-control: no-store`. With a permanent redirect, browsers would remember the address and not ask again.

### When two links get the same code

Codes are random, so that nobody can guess the next one. Two may be the same, though that is rare. The database refuses the second, since the code is the primary key. `isDuplicate` recognises that error, and the next code is tried.

### Removing old links

`jobs.every` runs each night at 3. If several processes serve the app, only one of them does it. If the app was off at 3, it does it after the start.

Expired links stop working at once, not only after the clean-up, because `follow` checks the date itself.

### Which addresses are allowed

Only `http` and `https`. A link to `javascript:…` could run a script for whoever follows it. Anyone can still link to a harmful site, so a public service would also check addresses against a list of those.

## Read more

- [Rate limits and other protection](../../docs/protection.md)
- [Schedules](../../docs/jobs.md#adding-and-running-jobs)
