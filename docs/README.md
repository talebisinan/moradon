# Moradon documentation

New here? Begin with these two:

1. [Getting started](getting-started.md): a first app with a test
2. [Structuring an app](structure.md): how to split it up as it grows

## Guides

Each starts with a small example that you can run, followed by the details.

| Guide | What it covers |
| --- | --- |
| [Routes and middleware](routes.md) | Routes, checked inputs, middleware and API documentation |
| [Database](database.md) | SQLite and PostgreSQL, transactions and migrations |
| [Sessions, accounts and email](accounts.md) | Cookies, sign-up, login and sending email |
| [Background jobs](jobs.md) | Work that runs later or on a schedule |
| [Sockets and live updates](live-updates.md) | WebSockets, server-sent events and channels |
| [Files and pages](pages.md) | Static files, and pages bundled by Bun |
| [Typed client](client.md) | Calling an app over HTTP, shared memory or directly |
| [Shared memory](shared-memory.md) | A faster connection between services on one machine |
| [Tests](tests.md) | Testing an app without a server |
| [Settings and logs](settings-and-logs.md) | Typed environment variables, and what is logged |
| [Protection and time limits](protection.md) | What is on by default, and how to change it |
| [Clustering](processes.md) | Worker processes, how they share state, crashes, reloads and several machines |
| [Heavy work in threads](threads.md) | Resizing images and the like, without holding up other requests |
| [Deploying](deploying.md) | Docker, Caddy, or a single executable |

## Background

- [Design decisions](design.md): how Moradon is built, and why
- [Speed](speed.md): benchmarks, and how they were made
- [Limits](limits.md): what it can't do

The [examples](../examples) are complete apps to read and run.
