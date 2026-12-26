import { afterEach, beforeEach, expect, type Mock, spyOn, test } from "bun:test";
import { App, log, serve, withLogDetails } from "../src/index.ts";

let out: Mock<typeof console.log>;
let err: Mock<typeof console.error>;
beforeEach(() => {
  process.env.LOG_LEVEL = "info";
  process.env.LOG_FORMAT = "json";
  out = spyOn(console, "log").mockImplementation(() => {});
  err = spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  delete process.env.LOG_LEVEL;
  delete process.env.LOG_FORMAT;
  out.mockRestore();
  err.mockRestore();
});
/** Lines of JSON are written together, a bit later. */
async function linesOf(mock: Mock<any>) {
  await Bun.sleep(20);
  return mock.mock.calls.flatMap(([lines]: any[]) =>
    lines.split("\n").map((line: string) => JSON.parse(line)),
  );
}

test("messages are lines of JSON, with what is around them", async () => {
  withLogDetails({ job: 1 }, () => log.with({ user: 7 }).info("paid", { amount: 12n, at: new Date(0) }));
  log.debug("too much");
  expect(await linesOf(out)).toEqual([
    {
      time: expect.any(String),
      level: "info",
      message: "paid",
      job: 1,
      user: 7,
      amount: "12",
      at: "1970-01-01T00:00:00.000Z",
    },
  ]);
});

test("secrets are hidden, and nothing makes a message fail", async () => {
  const loop: Record<string, unknown> = { userPassword: "p", headers: { Authorization: "a", accept: "b" } };
  loop.self = loop;
  const broken = Object.defineProperty({}, "x", {
    enumerable: true,
    get: () => {
      throw new Error("no");
    },
  });
  log.error("odd", { loop, broken, error: new TypeError("bad", { cause: "why" }) });
  const [line] = await linesOf(err);
  expect(line.loop).toEqual({
    userPassword: "[hidden]",
    headers: { Authorization: "[hidden]", accept: "b" },
    self: "[circular]",
  });
  expect(line.broken).toContain("can't be shown");
  expect(line.error).toMatchObject({
    name: "TypeError",
    message: "bad",
    cause: "why",
    stack: expect.any(String),
  });
});

test("text is for people", () => {
  process.env.LOG_FORMAT = "text";
  log.error("payment failed", { orderId: 7, apiKey: "x", error: new Error("no money") });
  const line = Bun.stripANSI(err.mock.calls[0]![0]);
  expect(line).toMatch(/^\d\d:\d\d:\d\d error payment failed orderId=7 apiKey=\[hidden\]\n/);
  expect(line).toContain("no money");
});

test("serve logs each request, and what is logged for it has the same id", async () => {
  const app = new App()
    .get("/hello/:name", async (c) => {
      await Bun.sleep(1);
      log.info("greeting");
      return c.text(c.req.param("name"));
    })
    .get("/broken", () => {
      throw new Error("oh no");
    });
  await using server = await serve(app, { port: 0, signals: false });
  const send = (path: string, id: string) =>
    fetch(new URL(path, server.url), { headers: { "x-request-id": id } });
  const answer = await send("/hello/ada?token=abc", "id-1");
  expect(answer.headers.get("x-request-id")).toBe("id-1");
  expect((await send("/broken", "not an id")).headers.get("x-request-id")).toMatch(/^[\w-]{36}$/);
  const [serving, greeting, hello, broken] = await linesOf(out);
  expect(serving.message).toBe(`serving ${server.url}`);
  expect(greeting).toMatchObject({ message: "greeting", requestId: "id-1" });
  expect(hello).toMatchObject({
    message: "GET /hello/ada",
    status: 200,
    ms: expect.any(Number),
    requestId: "id-1",
  });
  const [failure] = await linesOf(err);
  expect(failure.error.message).toBe("oh no");
  expect(failure.requestId).toBe(broken.requestId);
  expect(JSON.stringify(await linesOf(out))).not.toContain("abc");
});

test("nothing is lost when the process ends", async () => {
  const module = new URL("../src/log.ts", import.meta.url).pathname;
  const run = (end: string) => {
    const code = `import { log } from "${module}"; log.info("one"); log.info("two"); ${end}`;
    const env = { ...process.env, LOG_FORMAT: "json", LOG_LEVEL: "info" };
    return Bun.spawnSync([process.execPath, "-e", code], { env }).stdout.toString().trim().split("\n").length;
  };
  expect(["", "process.exit(1)", "throw new Error()"].map(run)).toEqual([2, 2, 2]);
});
