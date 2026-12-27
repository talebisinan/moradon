# Hello

Two routes in one file, with a test. [Getting started](../../docs/getting-started.md) builds nearly the same step by step.

## Run it

From the root of the repository, after `bun install`:

```sh
bun src/cli/main.ts dev examples/hello/main.ts
```

In another terminal:

```sh
curl -H "content-type: application/json" -d '{"name":"Ada"}' http://localhost:3000/greetings
```

With an empty name, the answer is a 400 that says what is wrong. The schema in [`app.ts`](app.ts) is all that it takes.
