# Clustering

A single process runs your JavaScript on one CPU core. To use all cores, Moradon can run your app in several processes, called **workers**.

## Example: an app in two processes

Each answer says which process it came from. To run it, [install Moradon](getting-started.md#install) in a folder and add these files:

```ts
// app.ts
import { App } from "moradon";

export default new App().get("/", (c) => c.text(`process ${process.pid}\n`));
```

```ts
// main.ts
import { serve } from "moradon";

await serve(new URL("./app.ts", import.meta.url), { processes: 2 });
```

```sh
bun main.ts
# in another terminal
curl http://localhost:3000
```

## How it works

```ts
await serve(new URL("./app.ts", import.meta.url), { processes: 4 });
```

```text
main process           starts the workers and passes messages between them
├── worker 1 ─┐
├── worker 2 ─┤
├── worker 3 ─┼── port 3000
└── worker 4 ─┘        each worker runs the whole app
```

- **Workers:** each one loads `app.ts` and runs the whole app. The default is one per CPU core.
- **Requests:** all workers listen on the same port, and Linux gives each new connection to one of them. Requests don't pass through the main process.
- **The main process** starts the workers, checks that they respond, and passes messages between them. It runs none of your code, so a bug in your app can't crash it.

`serve(app)`, with the app instead of a URL, runs everything in a single process. That is simpler for development and tests.

## How workers share state

Workers are separate processes, so **they don't share memory**. A variable in your code exists once in each worker, and changing it in one doesn't change it in the others:

```ts
let visits = 0; // wrong: every worker counts for itself
app.get("/", (c) => c.text(`${++visits}`));
```

These parts of Moradon work across all workers without setup:

| What | How it's shared |
| --- | --- |
| [Channels](live-updates.md), for WebSockets and live updates | A worker sends each message to the main process over a Unix socket, and that passes it on to the other workers |
| Rate limits | The main process counts for all workers. The counts start again when it restarts |
| Sessions, with `SqlSessions` | In your SQL database |
| [Accounts](accounts.md) and [jobs](jobs.md) | In your SQL database. Each job is taken by one worker |

Keep everything else that must be the same for everyone in the database. To tell the other workers that something changed, publish it to a channel:

```ts
const prices = new Channel<Price>("prices");

prices.subscribe("changed", (price) => cache.set(price.id, price)); // runs in every worker
prices.publish("changed", price); // from any worker
```

- A channel doesn't store messages, so a worker that starts later doesn't get earlier ones. Load the current state from the database.
- Messages from one worker arrive in the order they were sent. Messages from different workers can arrive in a different order in each.
- `MemorySessions` is refused in a cluster, because each worker would have its own sessions.
- Code at the top level of `app.ts` runs once in every worker. Use a [job](jobs.md) for work that must happen only once.

## Crashes, stops and reloads

| What happens | What Moradon does |
| --- | --- |
| A worker crashes, or doesn't respond for 30 seconds (`hangSeconds`) | Starts a new worker in its place. Only the requests and sockets of that worker are lost |
| `SIGTERM` or `SIGINT` | Finishes open requests for up to 10 seconds (`stopSeconds`), closes what `app.with` and `app.onStop` registered, and exits. A second signal exits at once |
| `SIGHUP`, or `server.reload()` | Replaces one worker after the other with one that loads the current code. If the new code doesn't start, the old worker keeps running |
| A replacement worker fails to start 8 times in a row | Exits with an error, so that Docker or systemd can react |
| The main process is killed | The workers exit too |

## Several machines

Workers on different machines or in different containers have no common main process. Use PostgreSQL to connect them:

```ts
const database = new Database("postgres://…");
const bus = new PostgresBus(database);
const rooms = new Channel<Message>("rooms", { bus });

app.use(rateLimit({ name: "api", limit: 100, windowSeconds: 60, store: new SqlRateLimits(database) }));
app.with(database).with(bus);
```

`PostgresBus` sends the messages of channels with `LISTEN` and `NOTIFY`, and reconnects by itself. `SqlRateLimits` counts in the database.

## Good to know

**Reloads under heavy load:** when a process stops, Linux resets the connections that it had yet to accept. With 8 clients that connected as fast as they could, that was about 1 of 14,000 new connections. Open connections aren't affected. To avoid nearly all of it, set `net.ipv4.tcp_migrate_req=1` (Linux 5.14), such as with `docker run --sysctl net.ipv4.tcp_migrate_req=1`.

## Threads

Over [shared memory](shared-memory.md), an app can also run on several threads of one process. Workers are the better choice for most apps, because a crash affects only one of them. Threads don't share channels or rate limits.

`shmService(app)` makes an app a service of `shm-transport`:

```ts
// service.ts
export default () => shmService(app);

// main.ts
await serveOnThreads({ path, threads: 4, service: new URL("./service.ts", import.meta.url) });
```
