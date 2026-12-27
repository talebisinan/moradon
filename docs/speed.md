# Performance

For most apps, the framework isn't what takes the time. Moradon adds 1 to 3 µs to a request, while a small request over HTTP takes about 30 µs in all. What your handlers do, such as database queries, counts for more than either.

All numbers here are from one desktop computer. Use them to compare the rows with each other, not to predict your own server. [How it was measured](#how-it-was-measured) has the details.

## Database and sessions

What one process can answer over HTTP, with 64 requests at the same time:

| What the handler does | Requests/s |
| --- | --- |
| Returns a small JSON object | 115k |
| The same, with request logging | 110k |
| Reads a row from SQLite | 86k |
| Writes 20 rows to SQLite in a transaction | 20k |
| Reads a session from SQLite | 70k |
| Reads a session from PostgreSQL on the same machine | 47k |
| Reads a session [kept in memory](sessions.md#save-a-query-per-request) | 101k to 103k |

Reading from the database costs more than anything the framework does.

## More workers

Requests per second with 1 to 8 [workers](clustering.md) and 48 requests at the same time:

| Handler | Connection | 1 worker | 2 workers | 4 workers | 8 workers |
| --- | --- | --- | --- | --- | --- |
| Computes for 0.5 ms | HTTP | 1,964 | 3,915 | 7,845 | 15,531 |
| | Shared memory | 1,987 | 3,979 | 7,950 | 15,894 |
| Does nothing | HTTP | 123k | 125k | 122k | 121k |
| | Shared memory | 501k | 490k | 540k | 514k |

- **If handlers do real work, 8 workers answer 8 times as many requests.**
- **If handlers do nothing, more workers don't help in this test**, because the single test client can't send requests any faster.

A WebSocket message takes 19 to 32 µs to reach a client of the same worker, and 32 to 55 µs to reach a client of another worker.

For handlers that compute for a long time, see the comparison in [Threads](threads.md#when-to-use-it).

## HTTP and shared memory

[Shared memory](shared-memory.md) connects two services on the same machine without the network. Over it, one request at a time is 15 to 18 times faster than over HTTP. With pauses between requests, it's about 4 times faster, because both sides have to wake up first.

**`GET`** that reads a path parameter and returns a small JSON object:

| Connection | Median | 99th percentile | Median after 1 ms pause | Requests/s | Range |
| --- | --- | --- | --- | --- | --- |
| HTTP | 30.4 µs | 74.4 µs | 49.2 µs | 122k | 118k to 124k |
| Shared memory | 1.7 µs | 5.6 µs | 12.1 µs | 1,092k | 1,064k to 1,119k |

**`POST`** of a small JSON object that is validated with Zod and returned:

| Connection | Median | 99th percentile | Median after 1 ms pause | Requests/s | Range |
| --- | --- | --- | --- | --- | --- |
| HTTP | 35.6 µs | 83.4 µs | 54.0 µs | 109k | 104k to 109k |
| Shared memory | 2.3 µs | 7.3 µs | 13.3 µs | 789k | 753k to 825k |

- **Median**: half of the requests were faster. They were sent one after the other.
- **99th percentile**: 1 in 100 requests took longer.
- **Requests/s**: with 32 requests at the same time.
- **Range**: the slowest and fastest of seven rounds. Differences below about 10% are noise.

## The framework alone

These requests go directly to `app.fetch`, without a network. So this is the time that Moradon itself takes:

| Request | Median |
| --- | --- |
| `GET` with a parameter | 1.45 µs |
| `GET` with a parameter and two query values | 1.50 µs |
| `POST` with validated JSON | 1.78 µs |
| Unknown path (404) | 1.15 µs |

A text response with one header set takes 0.53 µs in all, and 2.06 µs with 16 headers.

## How it was measured

On an AMD Ryzen 9 7900X3D (12 cores) with Linux 7.3, Bun 1.5.0 and Zod 4.6.7. The server and the client ran in separate processes. Numbers are the median of all rounds.

| Measurement | Date | Rounds | To repeat it |
| --- | --- | --- | --- |
| GET and POST | 2026-12-26 | 7 | `bun bench/bench.ts 7` |
| The framework alone | 2026-12-27 | several | With scripts that aren't in the repository |
| Database and sessions | 2026-12-27 | 7 | `bun bench/routes.ts 7` |
| Threads | 2026-12-27 | 5 | `bun bench/threads.ts 5` |
| More workers | 2026-12-26 | 2 | `bun bench/scaling.ts 2` |

- Other programs were running while the database, session and thread numbers were measured, so they are less exact than the others.
- The `GET` and `POST` tables are from just before the last changes to request handling, which made a difference of about 3%.
- To compare two versions of Moradon: `bun bench/compare.ts OLD_FOLDER NEW_FOLDER 7 --group main`.
