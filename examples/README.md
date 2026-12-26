# Examples

Read them in this order. Each adds something to the one before.

| Example          | What it shows                                                                 | Start reading at                      |
| ---------------- | ----------------------------------------------------------------------------- | ------------------------------------- |
| [`hello`](hello) | Two routes in one file                                                        | [`app.ts`](hello/app.ts)              |
| [`notes`](notes) | Logic kept apart from the routes, served over HTTP and shared memory          | [`notes.ts`](notes/notes.ts)          |
| [`shop`](shop)   | A folder for each feature, with a database, transactions and background email | [`create-app.ts`](shop/create-app.ts) |
| [`chat`](chat)   | Login, a WebSocket and a React page                                           | [`create-app.ts`](chat/create-app.ts) |

Run them from the root of the repository, after `bun install`:

```sh
bun src/cli/main.ts dev examples/shop/main.ts   # then open http://localhost:3000/docs
bun test ./examples/shop
```

`dev` starts the app again when you change a file, and prints emails instead of sending them.

The others start the same way, with their own `main.ts`. `notes` needs [`shm-transport`](https://github.com/talebisinan/shm-transport). While it runs, `bun examples/notes/client.ts` calls it over both connections.

[Structuring an app](../docs/structure.md) explains why the files are split the way they are.
