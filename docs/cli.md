# CLI

The `moradon` command creates projects, runs them during development, and builds them.

In a project that has Moradon installed, run it with `bunx`:

```sh
bunx moradon dev
```

## Commands

| Command | What it does |
| --- | --- |
| [`moradon new <folder>`](#moradon-new) | Create a project |
| [`moradon dev [file]`](#moradon-dev) | Run the app and restart it when files change |
| [`moradon add accounts`](#moradon-add-accounts) | Add sign-up and login to a project |
| [`moradon migration <name>`](#moradon-migration) | Create a SQL migration file |
| [`moradon build [file]`](#moradon-build) | Compile the app into one executable |

`file` is `src/main.ts` unless you name another.

## moradon new

Creates a project with a database, migrations, tests, API documentation and Docker files. Moradon isn't on npm yet, so run the command from a clone of the repository:

```sh
git clone https://github.com/talebisinan/moradon.git
bun moradon/src/cli/main.ts new my-app
cd my-app
bun run dev
```

Open http://localhost:3000/api/docs to see and try the routes.

| Option | What it adds |
| --- | --- |
| `--accounts` | Sign-up, login and password reset |
| `--page react` | A React frontend, served by the same app |

You can use both. The project then also has the React pages for signing up and logging in.

## moradon dev

Runs `src/main.ts` and restarts it when a file changes. It also prints emails to the terminal instead of sending them.

```sh
bunx moradon dev
bunx moradon dev examples/shop/main.ts
```

## moradon add accounts

Adds [user accounts](accounts.md) to a project made with `moradon new`. It creates the settings and forms, and edits the file where the app is put together. If that file doesn't look as expected, the command leaves it alone and prints what to change by hand.

```sh
bunx moradon add accounts
```

## moradon migration

Creates an empty SQL file in `migrations/`:

```sh
bunx moradon migration add-users
# made migrations/20261227214638_add_users.sql
```

The name starts with the date and time, so that two people who each add a migration don't get the same number.

See [Migrations](database.md#migrations).

## moradon build

Compiles the app, its pages and its migrations into one file in `dist/`. The file runs on machines without Bun. Building needs Bun 1.5.

```sh
bunx moradon build
```

| Option | What it does |
| --- | --- |
| `--asset <path>` | Includes a file or folder that the app reads while it runs. Can be repeated |
| `--pages` | Only bundles the HTML pages, and doesn't make an executable |

See [Single executable](deploying.md#single-executable).
