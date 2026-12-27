# Working on Moradon

The tests of shared memory need [`shm-transport`](https://github.com/talebisinan/shm-transport) in a folder beside this one.

```sh
(cd ../shm-transport/bindings/bun && bun install && bun run build) # needs Rust
bun install
bun test
bun run check   # types, some of which the tests rely on
bun run lint
bun run bench   # takes about two minutes
bun bench/compare.ts OLD_FOLDER NEW_FOLDER   # how much faster or slower a change is
bun bench/scaling.ts
bun bench/routes.ts   # databases and sessions
bun bench/threads.ts
bun bench/build.ts   # needs Bun 1.5
bun run site         # makes the website in site/dist, needs Bun 1.5
bun src/cli/main.ts dev examples/chat/main.ts   # and the others in examples/
```

`templates/` has what `moradon new` and `moradon add` put into projects: `server/` for every project, and a folder for each kind of page. To add another kind, describe it in [`src/cli/pages/`](src/cli/pages/page-kind.ts) as `react.ts` does, and list it in `pages.ts`.

With `TEST_POSTGRES_URL=postgres://…`, the tests also use that database, for all that is kept or sent there. They drop tables there whose names start with `moradon_`, so give them a database of their own.
