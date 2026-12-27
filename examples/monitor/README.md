# Uptime monitor

It checks web sites once a minute, shows the results live on a page, and tells another service when a site goes down or comes back. It shows live updates, and a webhook with a signature and retries.

## Run it

From the root of the repository, after `bun install`:

```sh
SITES=https://example.com,http://localhost:4000 bun src/cli/main.ts dev examples/monitor/main.ts
```

Open http://localhost:3000. The first check comes a minute after the start. Nothing runs at port 4000, so that site is shown as down.

To have changes sent somewhere, also set `WEBHOOK_URL` and a `WEBHOOK_SECRET` of at least 16 characters.

## How it works

### Checking once, not once per process

[`create-app.ts`](create-app.ts) uses `jobs.every`. The database decides which process does the next check, so ten processes don't check ten times.

`checkAll` gets a `signal` from the job, and passes it on to `fetch`. When the app stops, open requests end at once. [`monitor.ts`](monitor.ts) then throws, and doesn't take the site for down.

### Live updates

Each check is published to a `Channel`, which carries it to all processes. `c.events` in [`routes.ts`](routes.ts) sends it on to the browsers that listen.

[`page.ts`](page.ts) loads the list each time the connection opens, and only then relies on the events. So it also shows what changed while the connection was broken.

### The webhook

[`alert.ts`](alert.ts) sends each change from a job:

- **If the other service is off**, the job is tried again, after about 10 seconds at first and up to 8 times.
- **If it answers 400 or 401**, trying again wouldn't help. `GiveUpError` ends the job, and it is kept in the list of failed jobs.
- **A message can arrive twice**, for example if the answer is lost. Its `id` stays the same, so the receiver can tell.
- **The signature** is made from the body and a secret that both sides know. The receiver computes the same and compares, as the [test](monitor.test.ts) does. A real one should compare with `timingSafeEqual` from `node:crypto`.

### Testing without a network

`Monitor` takes a `fetch`. The [test](monitor.test.ts) passes one that answers as it is told, so a site goes down and comes back in milliseconds.

### Why the sites come from a setting

A form where people enter addresses would let them send requests from inside your network. If you add one, check where an address leads before you ask it for anything.

## Read more

- [WebSockets and live updates](../../docs/websockets.md)
- [Jobs](../../docs/jobs.md)
- [Static files and frontend](../../docs/static-files.md)
