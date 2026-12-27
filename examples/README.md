# Examples

Complete apps to read and run, from the smallest to the largest.

| Example                   | What it shows                                                                        |
| ------------------------- | ------------------------------------------------------------------------------------ |
| [Hello](hello)            | Two routes in one file                                                               |
| [Notes](notes)            | Logic kept apart from the routes, served over HTTP and shared memory                 |
| [Shop](shop)              | A folder for each feature, with a database, transactions and email in the background |
| [Link shortener](links)   | A rate limit for some routes, redirects, and a clean-up every night                  |
| [Room bookings](bookings) | Accounts, what each user may do, and no double bookings                              |
| [Uptime monitor](monitor) | Checks on a schedule, live updates in the browser, and signed webhooks               |
| [Chat](chat)              | Login, a WebSocket and a React page                                                  |

Each has a page that explains how it works, and a test.

Run them from the root of the repository, after `bun install`:

```sh
bun src/cli/main.ts dev examples/shop/main.ts   # then open http://localhost:3000/docs
bun test ./examples/shop
```

`dev` starts the app again when you change a file, and prints emails instead of sending them.

The others start the same way, with their own `main.ts`. `notes` needs [`shm-transport`](https://github.com/talebisinan/shm-transport). While it runs, `bun examples/notes/client.ts` calls it over both connections.

[Project structure](../docs/project-structure.md) explains why the files are split the way they are.
