# Shared memory

Two services on the same Linux machine can call each other through shared memory instead of HTTP. Requests then skip the network. One request at a time is 15 to 18 times faster than over HTTP.

Your routes, middleware and validation don't change. HTTP keeps working at the same time.

## When to use it

| Situation | Use |
| --- | --- |
| Browsers, mobile apps or other machines call your app | HTTP. They can't reach shared memory |
| A service on the same machine makes many small calls | Shared memory |
| Your handlers spend their time on a database | HTTP. The connection is only a small part of the total |

It's off by default because it only works on one machine, uses more CPU, and needs a package that is built with Rust.

## Set it up

1. Install [`shm-transport`](https://github.com/talebisinan/shm-transport) in both services, following its instructions.

2. Give `serve` a path:

```ts
// users/main.ts
await serve(app, { port: 3000, shm: "/run/app/users.sock" });
```

3. Connect the [typed client](typed-client.md) to that path:

```ts
// orders/users.ts
import { client } from "moradon/client";
import { shm } from "moradon/shm";
import type app from "../users/app.ts";

const users = client<typeof app>(shm("/run/app/users.sock"));
const response = await users.get("/users/:id", { param: { id: 1 } });
```

**Protect the file.** Any program that can open it can call every route, so put it in a folder that only your services can read.

The [notes example](../examples/notes) is a complete app that uses both connections.

## Several workers

One connection always uses the same [worker](clustering.md). To spread calls over four workers, open four connections: `shm(path, { connections: 4 })`.

## When the service restarts

The client reconnects by itself, and a [reload](clustering.md#restart-without-downtime) loses no requests. If a worker crashes, the calls it was handling fail. They aren't sent again, because the service may already have acted on them.

## Limits

- A message can have up to 1 MiB.
- WebSockets and server-sent events need HTTP.
- After each call, both sides check for the next one for up to 50 µs before they sleep. This makes it fast, but keeps a CPU core busy on each side under load.
