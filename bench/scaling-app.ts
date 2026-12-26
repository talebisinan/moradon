import { App, Channel } from "../src/index.ts";

/** About as long as a handler that renders a page or works on a larger JSON document. */
const WORK_MS = 0.5;

const room = new Channel<number>("room");

function work(): void {
  const end = performance.now() + WORK_MS;
  while (performance.now() < end);
}

export default new App()
  .get("/short", (c) => c.json({ pid: process.pid }))
  .get("/work", (c) => {
    work();
    return c.json({ pid: process.pid });
  })
  .ws("/room", () => ({
    open: (socket) => {
      socket.join(room, "all");
      socket.send(process.pid);
    },
    message: (_, sentAt) => room.publish("all", sentAt as number),
  }));
