# Design decisions

The main decisions behind Moradon, and where to find each one in the code.

- **Routes are defined once, and reached in several ways.** The same app answers over HTTP, over shared memory for services on the same machine, and by a direct call in tests. See [`src/shm`](../src/shm), [`src/testing/visitor.ts`](../src/testing/visitor.ts) and the [notes example](../examples/notes).
- **The app's type is the contract.** Each route adds to the type of `App`, and the client reads routes, inputs and replies from it. Nothing is generated. See [`src/app.ts`](../src/app.ts), [`src/client.ts`](../src/client.ts) and [Typed client](client.md).
- **Bring your own schemas.** Inputs are checked through [Standard Schema](https://standardschema.dev), so Zod, Valibot and ArkType work. See [`src/schema.ts`](../src/schema.ts).
- **Safe without code.** Requests from other sites, slow handlers and large bodies are dealt with by default. See [Protection](protection.md).
- **The database is the infrastructure.** Jobs, sessions and, with PostgreSQL, live updates and rate limits across machines need no other service. See [`src/jobs`](../src/jobs), [`src/session.ts`](../src/session.ts), [`src/postgres-bus.ts`](../src/postgres-bus.ts) and [`src/rate-limit-store.ts`](../src/rate-limit-store.ts).
- **A transaction follows the calls.** Code that `database.transaction` calls is part of it, without passing it around. See [`src/database/scope.ts`](../src/database/scope.ts) and [Database](database.md).
- **No request reuses the objects of another.** That would save 1 to 9% of a direct call's time. But a handler can keep its context after the reply, and would then see the data of the next user. See [`src/context.ts`](../src/context.ts) and [Speed](speed.md).
- **A logout counts at once, unless you choose otherwise.** Remembering logins in each process saves a query per request, but a login may then outlive its logout for a moment. So it's off by default. See [`src/short-cache.ts`](../src/short-cache.ts) and [Remembering logins](accounts.md#remembering-logins).
- **A crash is expected.** The main process runs none of the app's code, and replaces workers that crash or hang. See [`src/cluster`](../src/cluster) and [Clustering](processes.md).
- **Nothing is lost without a word.** A socket that may have missed messages is closed, so that the client connects again. See [Live updates](live-updates.md).
- **The domain stays out of the routes.** It throws its own errors, and `onError` says what they mean for a client. See [Structuring an app](structure.md).
- **No dependencies.** Email and shared memory each need one package, only if you use them. See [`package.json`](../package.json).
