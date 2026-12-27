import { expect, test } from "bun:test";
import { App, compress, serve } from "../src/index.ts";
import { accepts } from "../src/middleware/compress.ts";

const TEXT = "some words, ".repeat(500);
const LONG = "more words, ".repeat(10_000);
const app = new App()
  .use(compress())
  .get("/text", (c) => {
    c.header("etag", '"v1"');
    return c.text(TEXT);
  })
  .get("/long", (c) => c.json({ LONG }, 201))
  .get("/file", (c) => c.body(new Blob([TEXT], { type: "text/css" })))
  .get("/short", (c) => c.text("hi"))
  .get("/image", (c) => c.body(new TextEncoder().encode(TEXT), 200, "image/png"))
  .get("/random", (c) => c.body(crypto.getRandomValues(new Uint8Array(5000)), 200, "text/plain"))
  .get("/kept", (c) => {
    c.header("cache-control", "no-transform");
    return c.text(TEXT);
  })
  .get("/events", (c) =>
    c.events(async function* () {
      yield TEXT;
    }),
  )
  .get("/nothing", (c) => c.body(null, 204));
const get = (path: string, encoding = "gzip, deflate, br, zstd") =>
  app.request(path, { headers: { "accept-encoding": encoding } });

test("text is smaller for those who can read it", async () => {
  await using server = await serve(app, { port: 0, signals: false, logRequests: false });
  for (const encoding of ["zstd", "gzip"]) {
    // `fetch` reads it by itself.
    const read = (path: string) =>
      fetch(new URL(path, server.url), { headers: { "accept-encoding": encoding } });
    const text = await read("/text");
    expect(text.headers.get("content-encoding")).toBe(encoding);
    expect(text.headers.get("etag")).toBe('W/"v1"');
    expect(await text.text()).toBe(TEXT);
    const long = await read("/long");
    expect(long.status).toBe(201);
    expect(long.headers.get("content-type")).toBe("application/json");
    expect(await long.json()).toEqual({ LONG });
    expect(await (await read("/file")).text()).toBe(TEXT);
  }
  expect((await (await get("/text")).bytes()).length).toBeLessThan(TEXT.length / 10);
});

test("everything else stays as it is", async () => {
  const plain = await get("/text", "br");
  expect(plain.headers.get("content-encoding")).toBeNull();
  expect(plain.headers.get("vary")).toBe("accept-encoding");
  expect(plain.headers.get("etag")).toBe('"v1"');
  for (const path of ["/short", "/image", "/random", "/kept", "/events", "/nothing"]) {
    expect([path, (await get(path)).headers.get("content-encoding")]).toEqual([path, null]);
  }
});

test("Accept-Encoding is understood", () => {
  expect(accepts("gzip, br;q=0.5", "br")).toBe(true);
  expect(accepts("br;q=0, *", "br")).toBe(false);
  expect(accepts("gzip, *;q=0.1", "br")).toBe(true);
  expect(accepts("GZIP", "gzip")).toBe(true);
  expect(accepts("*;q=0", "gzip")).toBe(false);
  expect(accepts(undefined, "gzip")).toBe(false);
});
