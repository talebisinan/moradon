# Clustering

One process runs your JavaScript on one CPU core. To use all cores, run several copies of your app, called **workers**.

Pass `serve` the URL of the file that exports your app, instead of the app itself:

```ts
// app.ts
import { App } from "moradon";

export default new App().get("/", (c) => c.text(`process ${process.pid}\n`));
```

```ts
// main.ts
import { serve } from "moradon";

await serve(new URL("./app.ts", import.meta.url), { port: 3000 });
```

`serve` needs the file, not the app, because each worker is a new process that has to load the code itself. It starts one worker per CPU core. Change that with `{ processes: 4 }`.

| | `serve(app)` | `serve(new URL("./app.ts", import.meta.url))` |
| --- | --- | --- |
| Processes | 1 | One worker per CPU core, plus one that manages them |
| Good for | Development, tests, small apps | Production |
| After a crash | The app is down | The worker is replaced, and the others continue |

## How it works

```text
main process           starts and watches the workers
├── worker 1 ─┐
├── worker 2 ─┤
├── worker 3 ─┼── port 3000
└── worker 4 ─┘        each one runs your whole app
```

All workers listen on the same port, and Linux distributes new connections between them. Requests don't pass through the main process. It doesn't run your code either, so a bug in your app can't crash it.

You will also see one more small process, the guard. A killed main process can't stop a worker that hangs, and that worker would keep the port. The guard waits for this case and then kills the worker.

Clustering has only been tested on Linux.

## Workers don't share variables

Each worker has its own memory, so a variable has a different value in each:

```ts
let visits = 0; // wrong: every worker counts for itself
app.get("/", (c) => c.text(`${++visits}`));
```

Save shared data in the [database](database.md). These features already work across all workers:

| Feature | Where the data is |
| --- | --- |
| [Channels](websockets.md#channels), WebSockets, live updates | Messages are passed on by the main process |
| [Rate limits](security.md#rate-limiting) | Counted in the main process. They start again when it restarts |
| [Sessions](sessions.md) with `SqlSessions`, [accounts](accounts.md) | In the database |
| [Jobs](jobs.md) | In the database. Each job runs in one worker |

If you keep a cache in memory, use a channel to tell the other workers about changes:

```ts
const prices = new Channel<Price>("prices");

prices.subscribe("changed", (price) => cache.set(price.id, price)); // runs in every worker
prices.publish("changed", price);                                   // from any worker
```

Code at the top of `app.ts` runs in every worker. For something that must happen once, such as a nightly cleanup, use a [scheduled job](jobs.md#schedules).

## Restart without downtime

Send `SIGHUP` to the main process, or call `await server.reload()`. Workers are replaced one at a time by new ones that load the current code. If the new code doesn't start, the old workers keep running.

## What happens when something fails

| Event | Result |
| --- | --- |
| A worker crashes, or doesn't respond for 30 seconds | It's replaced. Only its own requests and sockets are lost |
| New workers fail to start 8 times in a row | The app exits with an error, so that Docker or systemd notices |
| `SIGTERM` or `SIGINT` | Open requests get 10 seconds to finish, then the app exits. A second signal exits immediately |
| The main process is killed | The workers finish their requests and exit. One that hangs is killed after `stopSeconds` plus 2 seconds, so the port is free again |

## Several machines

Workers on different machines don't have a common main process. Connect them through PostgreSQL:

```ts
import { App, Database, PostgresBus, rateLimit, SqlRateLimits } from "moradon";

const database = new Database("postgres://…");

new App()
  .with(new PostgresBus(database)) // channels reach all machines
  .use(rateLimit({ name: "api", limit: 100, windowSeconds: 60, store: new SqlRateLimits(database) }));
```

- **`PostgresBus`** sends channel messages through PostgreSQL. All channels of the app use it.
- **`SqlRateLimits`** counts requests in the database, so a client has one limit for all machines.
- Sessions, accounts and jobs need nothing else, since they already use the database.

To give only one channel a bus, use `new Channel("rooms", { bus })`. A program that publishes messages but doesn't serve an app needs this too, because there is no app to get the bus from.

## Dropped connections during a reload

When a worker stops, Linux drops the connections that it hadn't accepted yet. Under very heavy load, this affected about 1 in 14,000 new connections. Open connections aren't affected. On Linux 5.14 and newer, this setting passes them on to another worker instead:

```sh
sysctl -w net.ipv4.tcp_migrate_req=1
docker run --sysctl net.ipv4.tcp_migrate_req=1 my-app
```
