# Notes

A small service that other programs call, over HTTP or shared memory. The logic is kept apart from the routes and the database.

## Run it

It needs Linux and [`shm-transport`](https://github.com/talebisinan/shm-transport). From the root of the repository, after `bun install`:

```sh
bun src/cli/main.ts dev examples/notes/main.ts
```

In another terminal, call it over both connections:

```sh
bun examples/notes/client.ts
```

## How it works

- [`notes.ts`](notes.ts) has the logic. It says what it needs from a database with an interface, and throws errors of its own.
- [`sqlite-notes.ts`](sqlite-notes.ts) is that database.
- [`routes.ts`](routes.ts) turns requests into calls, and `NoteNotFound` into a 404.
- [`main.ts`](main.ts) opens both connections. The routes are the same for both.
- [`client.ts`](client.ts) calls the same routes twice. Only the connection is different.

## Read more

- [Shared memory](../../docs/shared-memory.md)
- [Typed client](../../docs/typed-client.md)
