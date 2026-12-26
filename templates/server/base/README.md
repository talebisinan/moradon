# my-app

```sh
bun install
bun run dev                    # http://localhost:3000/api/docs, and again whenever a file changes
bun test
bun run check                  # types
bun run build                  # one executable, in dist/ (needs Bun 1.5)
bun run migration add-users    # a file for a change of the database
bun run moradon add accounts   # sign-up, login and all that belongs to accounts
```

| Where               | What                                                                          |
| ------------------- | ----------------------------------------------------------------------------- |
| `src/app.ts`        | The settings, and what the app uses because of them                           |
| `src/create-app.ts` | How the parts go together                                                     |
| `src/notes/`        | One feature: `notes.ts` is the domain, with SQL and routes in files around it |
| `deploy/`           | Ways to run it on servers                                                     |
| `migrations/`       | Changes of the database. Each runs once, before the app starts                |

http://localhost:3000/api/docs lists all routes, and lets you try them.

The notes only show how things fit together. Replace them with your own first feature.

## On a server

Point your domain at the server, and put a file `.env` next to this one there:

```sh
DOMAIN=example.com
```

Then, with Docker:

```sh
docker compose --env-file .env -f deploy/one-server/compose.yaml up --build --detach --wait
```

That runs a process for each processor, gets certificates for HTTPS, keeps the data in a volume with a backup each day, and starts again after a crash. The same command updates the app. Each request is a line of JSON in the logs of `app`.

**SQLite is enough for one server.** For several, use PostgreSQL. With `DATABASE_URL=postgres://…`, live updates go through the database, so the app can run on any number of servers. [`deploy/several-servers`](deploy/several-servers/compose.yaml) shows that on one machine, and needs a `POSTGRES_PASSWORD` in `.env` too.

**The app can also be one executable**, compiled ahead of time with Bun 1.5, which starts faster and uses less memory. `bun run build` makes `dist/my-app`, for the kind of system that you build on. It needs neither Bun nor this folder. With Docker, add `-f deploy/compiled/compose.yaml` after the other file in the command above. Bun calls this experimental, so try your app that way before you rely on it.

`docker compose up --build` runs only the app, without HTTPS.
