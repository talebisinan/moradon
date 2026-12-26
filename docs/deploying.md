# Deploying

## Example: one executable

It needs Bun 1.5 to build, and nothing to run. To run it, [install Moradon](getting-started.md#install) in a new folder and add these files:

```ts
// src/app.ts
import { App } from "moradon";

export default new App().get("/", (c) => c.text("Hello from one file"));
```

```ts
// src/main.ts
import { serve } from "moradon";

await serve(new URL("./app.ts", import.meta.url));
```

```sh
bunx moradon build   # dist/ and the folder's name
./dist/*
```

## Servers

A project from `moradon new` has two examples in [`deploy`](../templates/server/base/deploy), with Docker and Caddy for HTTPS:

- **One server**, with SQLite in a volume, and a backup of it each day.
- **Several servers**, with PostgreSQL and a proxy that shares out the requests. With `PostgresBus` for channels, live updates reach everyone. Jobs and the limits of accounts use the database by themselves.

In both, requests that arrive during an update wait a moment for the new version.

## One executable

```sh
bun run moradon build   # dist/my-app
```

That compiles the app to machine code with [Bun's ahead-of-time compiler](https://bun.com/docs/compiler/aot), and packs it with Bun's runtime, the pages and `migrations/`. The file runs without Bun, `node_modules` and the code. It serves from several processes as `bun src/main.ts` does, replaces those that crash, and reads `.env` in the folder where it runs. [`deploy/compiled`](../templates/server/base/deploy/compiled) has a Docker image with it.

The project from `moradon new --page react` with one more route, on a virtual machine with 4 processors and Bun 1.5.0 (`bench/build.ts`, medians, 2026-12-23):

|                                              | From its code | Compiled |
| -------------------------------------------- | ------------- | -------- |
| Start of 4 processes, until the first answer | 128 ms        | 28 ms    |
| Memory of 4 processes after the start        | 96 MB         | 54 MB    |
| Memory of 2 processes after many requests    | 103 MB        | 50 MB    |
| `GET` that reads 100 rows from SQLite        | 14.0k/s       | 13.1k/s  |
| `POST` with JSON that Zod checks             | 79k/s         | 99k/s    |
| `POST` that writes a row to SQLite           | 9.5k/s        | 8.1k/s   |

- **Starts and memory are the reason to do this**, not speed. Reads are about the same, and writes were 6 to 15% slower.
- **Bun calls its compiler experimental**, so `bun src/main.ts` stays the default. Try your app compiled before you rely on it.
- It needs Bun 1.5, stops at type errors, and builds only for the kind of system that it runs on.
- **Files that the app reads while it runs** have to be packed, such as with `moradon build --asset public` for `files("./public")`. Bun warns of those that it sees.
- **To update without a pause**, put the new file in place of the old one with `mv`, and send the first process `SIGHUP`. That replaces the processes that serve the app. The one that starts them stays the old version until you restart it.
- `src/main.ts` has to name the app as `new URL("./app.ts", import.meta.url)`, or import it. `import.meta.main` is false there.
- **Zod** writes a function for each schema, which would be slow here, so it is told not to. Compiled, a check of an order took Zod 1.1 µs, Valibot 0.7 to 1.0 and ArkType 0.5. That is little next to the rest of a request, so there is no need to change your library for this.
- Tracers that patch packages as they load, such as OpenTelemetry's, don't work. [Bun lists what else differs](https://bun.com/docs/compiler/compatibility).

**Pages can be built ahead of time without this too.** `moradon build --pages` puts them in `dist/pages`, and `bun src/main.ts` then uses them instead of building them at each start, unless one of their files has changed since. The `Dockerfile` of new projects does that.
