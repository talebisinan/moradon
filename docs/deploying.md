# Deploying

In production, run your app in [several processes](clustering.md), behind a proxy that handles HTTPS.

## Checklist

1. Start the app with `serve(new URL("./app.ts", import.meta.url))`, so that it uses all CPU cores and replaces crashed workers.
2. Set `NODE_ENV=production`.
3. Set [`proxies: 1`](security.md#behind-a-proxy) if one proxy is in front of the app, or rate limits treat all users as one.
4. Add a health check route, such as `.get("/health", (c) => c.text("ok"))`.
5. Give the app at least 15 seconds to stop, since it finishes open requests for up to 10.

## Docker

This runs `src/main.ts`, which should use the `serve` call from step 1 above:

```dockerfile
FROM oven/bun:1.4.5-slim
WORKDIR /app
ENV NODE_ENV=production
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production
COPY . .
USER bun
EXPOSE 3000
CMD ["bun", "src/main.ts"]
```

Until Moradon is on npm, `bun install` gets it from GitHub, and the `slim` image has no `git`. Add this line before `bun install`:

```dockerfile
RUN apt-get update && apt-get install --yes git
```

Projects from [`moradon new`](cli.md#moradon-new) include their own copy of Moradon and a finished `Dockerfile`, so they don't need this.

## Complete setups

Projects from `moradon new` have two setups in their `deploy` folder, both with Docker Compose and HTTPS by [Caddy](https://caddyserver.com):

| Folder | What it runs |
| --- | --- |
| [`one-server`](../templates/server/base/deploy/one-server) | The app with SQLite, and a daily backup |
| [`several-servers`](../templates/server/base/deploy/several-servers) | Several copies of the app with PostgreSQL and a load balancer |

Start with one server. SQLite and one machine handle [thousands of requests per second](speed.md#database-and-sessions).

During an update, Caddy holds new requests for a few seconds until the new version is ready, so users don't see errors.

## Single executable

`moradon build` compiles your app into one file that runs without Bun, `node_modules` or your source code:

```sh
bunx moradon build   # creates dist/my-app
./dist/my-app
```

It starts faster and uses less memory, but doesn't answer requests faster:

| | `bun src/main.ts` | Compiled |
| --- | --- | --- |
| Start of 4 processes | 128 ms | 28 ms |
| Memory of 4 processes | 96 MB | 54 MB |
| Reads from SQLite | 14.0k/s | 13.1k/s |
| Writes to SQLite | 9.5k/s | 8.1k/s |

Requests per second and memory were measured with `bench/build.ts` on a small virtual machine with 4 CPU cores, reading 100 rows per request. So they are lower than those in [Performance](speed.md), which are from a fast desktop computer reading one row.

Before you use it:

- **Bun calls its compiler experimental**, so test the compiled app before you rely on it.
- You need Bun 1.5 to build, and the file only runs on the kind of system it was built on.
- [Several processes](clustering.md) work the same way. Write the path in `main.ts` exactly as `new URL("./app.ts", import.meta.url)`, since the build looks for that to find your app.
- Migrations and pages are included. Add other files that your app reads with `--asset`, for example `moradon build --asset public`.
- Tracing tools that modify packages while they load, such as OpenTelemetry's, don't work.

To update without downtime, replace the file using `mv` and send the main process `SIGHUP`. The main process then replaces its workers with new ones, which run the new version of your app. The main process itself stays the old version until you restart it, which only matters when you update Moradon.
