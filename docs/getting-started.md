# Getting started

A small app with one route, a checked input and a test.

## Install

You need [Bun](https://bun.com) 1.4.5 or newer. Moradon isn't on npm, so it is installed from its repository. [Zod](https://zod.dev) checks the input here, and any library that follows [Standard Schema](https://standardschema.dev) would do.

```sh
mkdir hello-moradon
cd hello-moradon
bun add git+https://github.com/talebisinan/moradon.git zod
```

## A route with a checked input

Make these two files in that folder.

```ts
// app.ts
import { App } from "moradon";
import { z } from "zod";

const Greeting = z.object({ name: z.string().min(1) });

export default new App().post("/greetings", { json: Greeting }, (c) => {
  const { name } = c.req.valid("json"); // a string, checked
  return c.json({ message: `Hello, ${name}!` }, 201);
});
```

```ts
// main.ts
import { serve } from "moradon";

await serve(new URL("./app.ts", import.meta.url), { port: 3000 });
```

## A test

It needs no server. `visitor` is a typed client that calls the app directly.

```ts
// app.test.ts
import { expect, test } from "bun:test";
import { visitor } from "moradon/testing";
import app from "./app.ts";

test("a name is greeted", async () => {
  const answer = await visitor(app).post("/greetings", { json: { name: "Ada" } });
  expect(answer.status).toBe(201);
  expect(answer.body).toEqual({ message: "Hello, Ada!" });
});

test("an empty name is refused", async () => {
  const answer = await visitor(app).post("/greetings", { json: { name: "" } });
  expect(answer.status).toBe(400);
});
```

```sh
bun test
```

## Run it

```sh
bun main.ts
```

In another terminal:

```sh
curl -H "content-type: application/json" -d '{"name":"Ada"}' http://localhost:3000/greetings
```

The answer is `{"message":"Hello, Ada!"}`.

## Next

- **A whole project.** `moradon new` makes one with a database, live updates, tests and ways to deploy it. See [Create a project](../README.md#create-a-project).
- **When one file gets too long**: [Structuring an app](structure.md).
- **How it is built, and why**: [Design decisions](design.md).
- **One feature at a time**: [all guides](README.md).
- **Complete apps to read**: [the examples](../examples).
