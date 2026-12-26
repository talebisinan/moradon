/** Serving an app over shared memory, and reaching one. This needs `shm-transport`. */
export { type ShmConnection, type ShmOptions, shm } from "./connection.ts";
export { type ShmServer, serveShm, shmService } from "./server.ts";
