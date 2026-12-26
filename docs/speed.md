# Speed

This compares the two ways to call a Moradon app: HTTP and shared memory.

**Over shared memory, one request at a time is 15 to 18 times faster than over HTTP.** With a pause between calls, it's about 4 times faster.

## What is compared

**HTTP** is how browsers, apps and other servers reach yours. Each request is written as text, goes through the network code of the operating system, and is parsed on the other side. That takes most of the time here.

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

## How to read the tables

- **Median**: half of the requests were faster than this. They were sent one at a time, each right after the last.
- **99% under**: only 1 in 100 requests took longer.
- **Median after a pause**: the same with a millisecond of pause before each request. Both sides go to sleep in between and have to wake up first, as in an app with little traffic.
- **Requests/s**: how many were answered with 32 requests at a time.
- **Lowest to highest**: the slowest and the fastest of the seven rounds behind that number.

**Ignore differences below about 10%.** The last column shows how much the same test varied from round to round.

## What it means for your app

- **In most apps, neither connection is what takes the time.** SQL queries and the work of the handlers usually take far longer.
- **Shared memory pays off for many small calls** between services on one machine. If the handler itself takes milliseconds, nobody notices the difference.

## How it was measured

- On 2026-12-26, on a desktop computer with an AMD Ryzen 9 7900X3D (12 cores) and Linux 7.3. Nothing else was using the CPU noticeably.
- With Bun 1.5.0 and Zod 4.6.7.
- The server and the client were one process each. Numbers are the median of seven rounds of half a second for each test, in a different order each round.
- The times include writing and parsing the JSON.

To repeat it, run `bun bench/bench.ts 7`. It takes about four minutes.

## With more worker processes

This measures requests per second with 1 to 8 [workers](processes.md) and 48 requests at a time, on the same computer and day. Numbers are the median of two rounds.

| Handler | Connection | 1 worker | 2 workers | 4 workers | 8 workers |
| --- | --- | --- | --- | --- | --- |
| Computes for 0.5 ms | HTTP | 1,964 | 3,915 | 7,845 | 15,531 |
| | Shared memory | 1,987 | 3,979 | 7,950 | 15,894 |
| Does nothing | HTTP | 123k | 125k | 122k | 121k |
| | Shared memory | 501k | 490k | 540k | 514k |

- **When handlers do real work, 8 workers answer 8 times as many requests as one.**
- **When handlers do nothing, more workers don't help here,** because the test has a single client, which can't send requests any faster.

**Messages between workers:** a WebSocket message takes 32 to 55 µs to reach a client of another worker, and 19 to 32 µs to reach one of the same worker. That includes the way from the sending client to the server.

To repeat it, run `bun bench/scaling.ts 2`.
