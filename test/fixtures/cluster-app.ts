/** An app that several processes serve, for the tests to kill them. */
import { readFileSync } from "node:fs";
import { z } from "zod";
import { App, Channel, Database, PostgresBus, rateLimit, SqlSessions, session } from "../../src/index.ts";
import page from "./page/index.html";

const {
  TEST_DATABASE = "",
  TEST_CACHE_SECONDS = "0",
  TEST_BUS,
  TEST_VERSION_FILE,
  TEST_STOP_FILE,
} = process.env;

const version = TEST_VERSION_FILE ? readFileSync(TEST_VERSION_FILE, "utf8") : "1";
if (version === "broken") throw new Error("this version doesn't start");

interface Said {
  readonly from: number;
  readonly text: string;
}

const bus = TEST_BUS ? new PostgresBus(new Database(TEST_BUS)) : undefined;
const rooms = new Channel<Said>("rooms", bus ? { bus } : {});
const store = new SqlSessions(new Database(TEST_DATABASE || "sqlite://:memory:"), {
  cacheSeconds: Number(TEST_CACHE_SECONDS),
});

const withSession = new App()
  .use(session<{ visits: number }>({ store }))
  .post("/start", (c) => {
    c.get("session").start({ visits: 0 });
    return c.json(process.pid);
  })
  .post("/end", (c) => {
    c.get("session").end();
    return c.json(process.pid);
  })
  .get("/", (c) => c.json({ pid: process.pid, data: c.get("session").data ?? null }));

export default new App()
  .page("/page", page)
  .onStop(async () => {
    if (TEST_STOP_FILE) await Bun.write(`${TEST_STOP_FILE}.${process.pid}`, "stopped");
  })
  .get("/pid", (c) => c.json(process.pid))
  .get("/version", (c) => c.json(version))
  .get("/slow", { query: z.object({ ms: z.coerce.number() }) }, async (c) => {
    await Bun.sleep(c.req.valid("query").ms);
    return c.json(process.pid);
  })
  .post("/crash", () => process.exit(3))
  .post("/hang", () => {
    for (;;) {}
  })
  .post("/say/:room", async (c) => {
    rooms.publish(c.req.param("room"), { from: process.pid, text: await c.req.text() });
    return c.json(process.pid);
  })
  .get("/events/:room", (c) => c.events(rooms.listen(c.req.param("room"))))
  .ws("/rooms/:room", (c) => ({
    open: (socket) => {
      socket.join(rooms, c.req.param("room"));
      socket.send({ from: process.pid, text: "joined" });
    },
    message: (socket, text) =>
      rooms.publish(c.req.param("room"), { from: process.pid, text: String(text) }, { except: socket }),
  }))
  .route("/session", withSession)
  .use(rateLimit({ name: "all", limit: 20, windowSeconds: 60 }))
  .get("/limited", (c) => c.json(process.pid));
