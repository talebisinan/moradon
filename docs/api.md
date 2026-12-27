# API reference

Everything that Moradon exports, in short form. Each section links to the guide that explains it.

| Import from | What it has |
| --- | --- |
| `moradon` | Everything for the server |
| `moradon/client` | `client`, `http`, `CallTimeoutError` |
| `moradon/testing` | `visitor`, `Outbox` |
| `moradon/shm` | `shm`, `serveShm`, `shmService` |

## App

Guides: [Routing](routing.md), [Middleware](middleware.md), [Error handling](error-handling.md)

`new App()` creates an app. Every method except `fetch` and `request` returns the app, so you can chain them.

| Method | What it does |
| --- | --- |
| `.get(path, options?, handler)` | Adds a route. Also `post`, `put`, `patch`, `delete`, `head`, `options` |
| `.ws(path, options?, setUp)` | Adds a [WebSocket](websockets.md) route |
| `.page(path, html)` | Serves an imported [HTML file](static-files.md#pages) |
| `.route(prefix, app)` | Mounts another app |
| `.use(middleware)` | Adds middleware for the routes after it |
| `.onError(ErrorClass, status)` | Sets the status code of an error class |
| `.onError((error, c) => …)` | Builds error responses. Return nothing to pass the error on |
| `.notFound((c) => …)` | Changes the response for unknown paths |
| `.docs(path, { title, description?, version? })` | Adds [API documentation](openapi.md) |
| `.with(resource)` | [Starts and stops](configuration.md#start-and-stop) something with the server |
| `.onStop(fn)` | Runs a function when the server has stopped |
| `.fetch(request)` | Answers a `Request` with a `Response`, without a server |
| `.request(path, init?)` | The same, for a path. Useful in tests |

**Route options:** `{ json?, query?, param?, docs? }`. The first three are [schemas](validation.md), and `docs` [describes the route](openapi.md#describe-a-route).

**Handler:** `(c, { json, query, param }) => response`. The second argument has the validated inputs.

## Context

Guide: [Request and response](request-response.md)

| Member | What it does |
| --- | --- |
| `c.req` | The request, see below |
| `c.json(value, status?)` | JSON response |
| `c.text(text, status?)` | Text response |
| `c.html(html, status?)` | HTML response, not escaped |
| `c.body(body, status?, contentType?)` | `null`, bytes, a file or a stream |
| `c.redirect(location, status?)` | Redirect, `302` by default |
| `c.events(source)` | [Server-sent events](websockets.md#server-sent-events) from an async iterable or generator function |
| `c.header(name, value, { append? })` | Sets a response header |
| `c.setCookie(name, value, options?)` | Sets a cookie |
| `c.deleteCookie(name, options?)` | Deletes a cookie. Use the same `path` and `domain` as when it was set |
| `c.get(name)`, `c.set(name, value)` | Variables shared by middleware and handlers |
| `c.signal` | Aborts when the client disconnects or the time is up |

**Cookie options:** `maxAge` (seconds), `path` (`"/"`), `domain`, `httpOnly` (`true`), `secure` (`true`), `sameSite` (`"lax"`). Without `maxAge`, the cookie is deleted when the browser closes.

### c.req

| Member | Returns |
| --- | --- |
| `param(name)`, `params()` | One or all path parameters |
| `query(name)`, `queries()` | One or all query parameters |
| `header(name)`, `headers` | One or all headers |
| `cookie(name)` | A cookie |
| `valid(source)` | A validated input, `"json"`, `"query"` or `"param"`. The same as the handler's second argument |
| `json()`, `text()`, `bytes()`, `formData()` | The body, as a promise |
| `method`, `path`, `host`, `ip` | Strings. `ip` and `host` can be `undefined` |

## serve

Guides: [Configuration](configuration.md#server-options), [Clustering](clustering.md)

| Call | What it does |
| --- | --- |
| `await serve(app, options?)` | Runs the app in this process |
| `await serve(url, options?)` | Runs the app that this file exports, in several processes |

All options are listed in [Server options](configuration.md#server-options). The result has:

| Member | What it is |
| --- | --- |
| `url` | The address, as a `URL` |
| `stop()` | Finishes open requests, then stops |
| `closed` | A promise that resolves when the server has stopped |
| `reload()` | Replaces all workers. Only with several processes |
| `processes` | The process IDs of the workers. Only with several processes |

## Middleware

| Function | Guide |
| --- | --- |
| `before(fn)`, `after(fn)`, `provide(name, fn)` | [Middleware](middleware.md#the-three-helpers) |
| `cors({ origin, credentials?, methods?, allowHeaders?, exposeHeaders?, maxAge? })` | [CORS](security.md#cors) |
| `rateLimit({ name, limit, windowSeconds, key?, store? })` | [Rate limiting](security.md#rate-limiting) |
| `secureHeaders({ contentSecurityPolicy?, httpsOnlySeconds? })` | [Security headers](security.md#security-headers) |
| `timeout(seconds)` | [Timeouts](security.md#timeouts) |
| `compress({ minBytes? })` | [Compression](static-files.md#compression). `minBytes` is `1024` by default |
| `session({ store, maxAge?, secure? })` | [Sessions](sessions.md) |

`files(folder, { cacheControl? })` is a handler for a path that ends in `/*`. See [Static files](static-files.md).

## Errors

Guide: [Error handling](error-handling.md)

| Class | What it's for |
| --- | --- |
| `HttpError(status, message, { headers?, cause? })` | Throw it to send an error response |
| `InvalidInputError` | Thrown when validation fails. Has `source` and `issues` |
| `GiveUpError(message)` | Throw it in a [job](jobs.md#retries) to stop retrying |
| `InvalidSettingsError` | Thrown by `settings` |
| `CallTimeoutError` | Thrown by the typed client. Import it from `moradon/client` |

## Database

Guide: [Database](database.md)

`new Database(url, { migrations?, maxConnections? })`, or `new Database(sql)` with your own `Bun.SQL` connection to PostgreSQL.

| Member | What it does |
| --- | --- |
| `` sql<Row>`…` `` | Runs a query and returns the rows, with a `count` |
| `sql(object)`, `sql(list)` | Values for `INSERT`, `UPDATE` and `IN` |
| `sql.unsafe(text, values?)` | Runs a string as SQL. Never include user input in it |
| `transaction(fn)` | Saves all queries in `fn`, or none. Returns what `fn` returns |
| `afterCommit(fn)` | Runs `fn` once the current transaction is saved |
| `isInTransaction` | Whether the code runs in a transaction |
| `adapter` | `"sqlite"` or `"postgres"` |
| `connection` | The underlying `Bun.SQL` |
| `start()`, `stop()` | Connects and closes. `app.with(database)` calls these |

`isDuplicate(error)` tells whether a query failed because a unique value is taken.

## Jobs

Guide: [Background jobs](jobs.md)

`new Jobs({ database, concurrency?, bus? })`

| Member | What it does |
| --- | --- |
| `define(name, handler, { attempts?, timeoutSeconds? })` | Describes a job and returns it. The handler gets `(input, { id, attempt, signal })` |
| `job.add(input, { delaySeconds?, key? })` | Adds one. Returns `false` if one with the same `key` exists |
| `every(name, schedule, handler)` | Runs it repeatedly. The schedule is `{ minutes }` or `{ cron, timeZone? }` |
| `failed(limit?)` | Lists failed jobs |
| `retry(id)` | Starts a failed job again |
| `runDue()` | Runs all due jobs, for tests |
| `start()`, `stop()` | Starts and stops running jobs. `app.with(jobs)` calls these |

## Accounts

Guide: [Accounts](accounts.md)

`new Accounts(options)`, with these [options](accounts.md#options).

| Member | What it does |
| --- | --- |
| `routes` | An app with all account routes |
| `required`, `optional` | Middleware that sets `c.get("user")` |
| `create(email, password)` | Creates an account without an email |
| `list()` | All accounts |
| `setPassword(id, password)` | Changes a password and ends all logins |
| `checkPassword(c, password)` | Throws if this isn't the logged-in user's password |
| `delete(id)` | Deletes an account |

## Sessions and cookies

Guide: [Sessions](sessions.md)

| Export | What it is |
| --- | --- |
| `session<Data>(options)` | Middleware that sets `c.get("session")`. Its type is `Session<Data>` |
| `SqlSessions(database, { cacheSeconds?, bus? })` | Stores sessions in the database |
| `MemorySessions()` | Stores sessions in memory, for tests |
| `SignedCookie(name, { secret, …cookieOptions })` | A cookie that users can't change. Has `get(c)`, `set(c, value)` and `delete(c)` |

## Channel

Guide: [Channels](websockets.md#channels)

`new Channel<Message>(name, { bus? })`

| Method | What it does |
| --- | --- |
| `publish(topic, message, { except? })` | Sends to all subscribers of the topic |
| `subscribe(topic, fn, { onMissed? })` | Calls `fn` for each message. Returns a function that unsubscribes |
| `listen(topic)` | An async iterator of the messages |
| `localCount(topic)` | The number of subscribers in this process |

`new PostgresBus(database, { name? })` carries messages [between machines](clustering.md#several-machines). Give each app its own `name` if several share a database.

## Threads

Guide: [Threads](threads.md)

`new Threads<typeof import("./file.ts")>(url, { threads?, maxWaiting? })`

| Method | What it does |
| --- | --- |
| `run(name, args, { signal? })` | Calls an exported function in a thread |

## Other exports

| Export | What it does |
| --- | --- |
| `fetch` | The standard `fetch`, but [cancelled with the request](request-response.md#stop-work-when-the-client-leaves) or job |
| `settings(schemas)` | Reads [environment variables](configuration.md#environment-variables) |
| `log` | [Logging](configuration.md#logging): `debug`, `info`, `warn`, `error`, `with` |
| `withLogDetails(details, fn)` | Adds details to everything that is logged while `fn` runs |
| `createMailer({ url, from })` | [Email](email.md) over SMTP |
| `SqlRateLimits(database)` | Counts [rate limits](security.md#rate-limiting) in the database |

## Client

Guide: [Typed client](typed-client.md)

`client<typeof app>(connection, { headers?, timeoutMs? })`

| Member | What it does |
| --- | --- |
| `.get(path, input?)` | Sends a request. Also `post`, `put`, `patch`, `delete`. The input is `{ param?, query?, json?, headers?, timeoutMs? }` |
| `.ws(path, input?)` | Opens a WebSocket |
| `http(origin, fetch?)` | A connection over HTTP |
| `shm(path, { connections? })` | A connection over [shared memory](shared-memory.md) |

A WebSocket has `send(message)`, `on("open" | "message" | "close", fn)`, `close()` and `isOpen`. You can also read it with `for await`.

## Testing

Guide: [Testing](testing.md)

| Export | What it does |
| --- | --- |
| `visitor(app)` | A typed client that calls the app directly and keeps cookies. They are in `cookies`, a `Map` |
| `new Outbox()` | A mailer that keeps emails. Has `mails`, `lastTo(address)` and `linkTo(address)` |
