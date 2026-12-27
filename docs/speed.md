# Speed

How long a request takes, what its parts cost, and how much one process or several can do.

- **Over shared memory, one request at a time is 15 to 18 times faster than over HTTP.** With a pause between calls, it's about 4 times faster.
- **Moradon's own work is a small part of an HTTP request.** For small requests, a direct call without any connection takes 1 to 3 µs. The same request over HTTP takes 25 to 36 µs.
- **What a handler does counts more than the framework.** A session in the database costs more than all of the routing.

## What is compared

**HTTP** is how browsers, apps and other servers reach yours. Each request is written as text, goes through the network code of the operating system, and is parsed on the other side. That takes most of the time here.

**A direct call** passes a request to `app.fetch` in the same process, as tests do. It shows what Moradon itself costs.

**Shared memory** is for two services on the same machine. Both processes read and write the same piece of memory, so a request skips the network. The routes and checks are the same. [Shared memory](shared-memory.md) explains how to use it, and why it's not on by default.

## GET

It reads a parameter from the path and answers with a small JSON object.

| Connection | Median | 99% under | Median after a pause | Requests/s | Lowest to highest |
| --- | --- | --- | --- | --- | --- |
| HTTP | 30.4 µs | 74.4 µs | 49.2 µs | 122k | 118k to 124k |
| Shared memory | 1.7 µs | 5.6 µs | 12.1 µs | 1,092k | 1,064k to 1,119k |

## POST

It sends a small JSON object, which is checked with Zod and sent back.

| Connection | Median | 99% under | Median after a pause | Requests/s | Lowest to highest |
| --- | --- | --- | --- | --- | --- |
| HTTP | 35.6 µs | 83.4 µs | 54.0 µs | 109k | 104k to 109k |
| Shared memory | 2.3 µs | 7.3 µs | 13.3 µs | 789k | 753k to 825k |

## Direct calls

What Moradon itself takes, for one request at a time:

| Request | Median |
| --- | --- |
| `GET` with a parameter | 1.45 µs |
| `GET` with a parameter and two query values | 1.50 µs |
| `POST` with JSON that is checked | 1.78 µs |
| Unknown path (404) | 1.15 µs |

Headers cost little: a route that only answers with text takes 0.53 µs if it sets one header, 0.80 µs with three, 1.24 µs with four and 2.06 µs with 16.

## How to read these tables

- **Median**: half of the requests were faster than this. They were sent one at a time, each right after the last.
- **99% under**: only 1 in 100 requests took longer.
- **Median after a pause**: the same with a millisecond of pause before each request. Both sides go to sleep in between and have to wake up first, as in an app with little traffic.
- **Requests/s**: how many were answered with 32 requests at a time.
- **Lowest to highest**: the slowest and the fastest of the seven rounds behind that number.

**Ignore differences below about 10%.** The last column shows how much the same test varied from round to round.

## What it means for your app

- **In most apps, neither connection is what takes the time.** SQL queries and the work of the handlers usually take far longer.
- **Shared memory pays off for many small calls** between services on one machine. If the handler itself takes milliseconds, nobody notices the difference.

## Databases and sessions

Requests per second over HTTP, answered by one process with 64 requests at a time:

| What the handler does | Requests/s |
| --- | --- |
| Answers with a small JSON object | 115k |
| The same, and the request is logged | 110k |
| Reads a row from SQLite | 86k |
| Writes 20 rows to SQLite in a transaction | 20k |
| Reads a session from SQLite | 70k |
| Reads a session from PostgreSQL on the same machine | 47k |
| Reads a session that the process [remembers](accounts.md#remembering-logins) | 101k to 103k |

**Heavy work** in a handler holds up all other requests of its process. [Heavy work in threads](threads.md#what-it-changes) has the numbers with and without threads.

## With more worker processes

This measures requests per second with 1 to 8 [workers](processes.md) and 48 requests at a time, on the same computer. Numbers are the median of two rounds.

| Handler | Connection | 1 worker | 2 workers | 4 workers | 8 workers |
| --- | --- | --- | --- | --- | --- |
| Computes for 0.5 ms | HTTP | 1,964 | 3,915 | 7,845 | 15,531 |
| | Shared memory | 1,987 | 3,979 | 7,950 | 15,894 |
| Does nothing | HTTP | 123k | 125k | 122k | 121k |
| | Shared memory | 501k | 490k | 540k | 514k |

- **When handlers do real work, 8 workers answer 8 times as many requests as one.**
- **When handlers do nothing, more workers don't help here,** because the test has a single client, which can't send requests any faster.

**Messages between workers:** a WebSocket message takes 32 to 55 µs to reach a client of another worker, and 19 to 32 µs to reach one of the same worker. That includes the way from the sending client to the server.

## How it was measured

All on a desktop computer with an AMD Ryzen 9 7900X3D (12 cores), Linux 7.3, Bun 1.5.0 and Zod 4.6.7. The server and the client were a process each. Times in the first two tables include writing and parsing the JSON.

| Measurement | Date | Rounds | To repeat it |
| --- | --- | --- | --- |
| GET and POST | 2026-12-26 | 7 | `bun bench/bench.ts 7` |
| Direct calls | 2026-12-27 | several | With scripts that aren't in the repository |
| Databases and sessions | 2026-12-27 | 7 | `bun bench/routes.ts 7` |
| Threads | 2026-12-27 | 5 | `bun bench/threads.ts 5` |
| Worker processes | 2026-12-26 | 2 | `bun bench/scaling.ts 2` |

- Numbers are the median of the rounds.
- **Other programs were running** while databases, sessions and threads were measured, so those numbers are less exact than the others. Compare them with each other, not with the first tables.
- Moradon's handling of requests has changed since the first two tables were measured. That made about 3% of difference to them, less than between two rounds.
- To compare two versions of Moradon, run `bun bench/compare.ts OLD_FOLDER NEW_FOLDER 7 --group main`.
- Sessions in PostgreSQL are measured if `TEST_POSTGRES_URL` names a database.
