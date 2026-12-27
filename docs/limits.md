# Limits

- **A message over shared memory holds up to 1 MiB**, unless you raise the `capacity` of `serveShm`. Streams and files are sent there as a whole.
- **Whoever can open the socket's file can call every route.** Middleware runs there as it does for HTTP, but nothing tells it which connection a request used.
- `shm-transport` only runs on Linux, and its native part has to be built with Rust.
- **Without `PostgresBus` and `SqlRateLimits`, channels and limits are shared by the processes of one `serve`**, and not with other machines or containers.
- If the main process is killed by `SIGKILL` while a process hangs, that process stays and keeps the port until it is killed too. Its folder in `/tmp` stays as well.
- With `cacheSeconds`, a request right after a logout may still get through in another process. See [Remembering logins](accounts.md#remembering-logins).
- If two requests update the same session at once, the later one counts.
- Several processes haven't been tried on anything but Linux.
- Sockets and events only work over HTTP.
- `files` doesn't answer requests for a part of a file, which Safari needs to play videos.
- Behind a proxy that changes `Host`, old browsers that don't send `Sec-Fetch-Site` are taken for another site.
- The documentation shows only those replies that `docs` names, since types don't exist at run time.
