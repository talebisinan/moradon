# Shared memory

When two services run on the same machine, HTTP is a detour: each call is turned into text, passed through the network code of the system, and parsed again. With shared memory, both processes read and write the same piece of memory, and the network is left out.

Your routes, middleware and checks stay the same. Only the way a call arrives is different.

## Example: one service calls another

Shared memory needs the package [`shm-transport`](https://github.com/talebisinan/shm-transport), which runs on Linux and is built with Rust. With that installed, the server needs one more option:

```ts
// main.ts, in the users service
await serve(app, { shm: "/run/app/users.sock" });
```

The app now answers over HTTP as before, and also at that path. The other service connects to it:

```ts
// in the orders service
import { client } from "moradon/client";
import { shm } from "moradon/shm";
import type app from "../users/app.ts";

const users = client<typeof app>(shm("/run/app/users.sock"));
const answer = await users.get("/users/:id", { param: { id: 1 } });
```

The [`notes` example](../examples/notes) is a complete app that does this.

## When it's worth it

| Your situation | Use |
| --- | --- |
| Browsers, mobile apps, or another machine call the app | HTTP. Shared memory can't reach them |
| A service on the same machine makes many calls in a row | Shared memory |
| A service on the same machine calls now and then | Either. The gain is smaller after a pause |
| Handlers spend most of their time on a database or another service | HTTP. The connection is a small part of the total |

## Why it isn't on by default

- **Most callers can't use it.** It only works between processes on one machine, so an app needs HTTP either way.
- **It would add a dependency.** Moradon has none, and runs wherever Bun does. Shared memory needs Linux and a library built with Rust.
- **It uses more CPU.** After each call, both sides keep checking for the next one for up to 50 µs before they sleep. That is where much of the speed comes from, but it keeps a CPU core busy on each side under load.
- **Access works differently.** Anyone who can open the socket's file can call every route. You should choose where that file is and who can read it.

## Good to know

- A message can hold up to 1 MiB.
- WebSockets and server-sent events only work over HTTP.
- [Typed client](client.md) covers reconnecting, timeouts and several connections. [Speed](speed.md) has the measurements.
