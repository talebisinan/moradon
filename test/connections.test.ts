/** The same calls have to give the same answers, whatever carries them. */
import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AppClient, type Connection, client, http } from "../src/client.ts";
import { serveShm, shm } from "../src/shm/index.ts";
import { shop } from "./fixtures/shop.ts";

type ShopRoutes = (typeof shop)["~routes"];

const folder = mkdtempSync(join(tmpdir(), "moradon-"));
const path = join(folder, "shop.sock");
const errors = spyOn(console, "error").mockImplementation(() => {});
let webServer: Bun.Server<undefined>;
let shmServer: Awaited<ReturnType<typeof serveShm>>;
const sharedMemory = shm(path);

beforeAll(async () => {
  webServer = Bun.serve({ port: 0, fetch: shop.fetch });
  shmServer = await serveShm(shop, { path });
});

afterAll(() => {
  sharedMemory.close();
  shmServer.force();
  webServer.stop(true);
  errors.mockRestore();
  rmSync(folder, { recursive: true });
});

const CONNECTIONS: Record<string, () => Connection> = {
  "a direct call": () => http("http://localhost", shop.fetch),
  HTTP: () => http(webServer.url.origin),
  "shared memory": () => sharedMemory,
};

describe.each(Object.keys(CONNECTIONS))("over %s", (name) => {
  let api: AppClient<ShopRoutes>;
  const headers = { authorization: "Bearer ada" };

  beforeAll(() => {
    api = client<typeof shop>(CONNECTIONS[name]!(), { headers });
  });

  test("text, and headers that middleware sets", async () => {
    const answer = await api.get("/");
    expect(answer).toMatchObject({ ok: true, status: 200, body: "hello" });
    expect(answer.headers.get("x-served-by")).toBe("shop");
    expect(answer.headers.get("content-type")).toBe("text/plain; charset=utf-8");
  });

  test("bytes", async () => {
    const { body } = await api.get("/bytes");
    expect(body).toEqual(new Uint8Array([1, 2, 255]));
  });

  test("a stream", async () => {
    const { body } = await api.get("/stream");
    expect(body instanceof Uint8Array ? new TextDecoder().decode(body) : body).toBe("<p>ünï</p>");
  });

  test("a parameter, and an answer whose type its status tells", async () => {
    const found = await api.get("/orders/:id", { param: { id: "a/b ü%" } });
    if (found.status !== 200) throw new Error("not found");
    expect(found.body).toEqual({ id: "a/b ü%", at: "1970-01-01T00:00:00.000Z" });
    const missing = await api.get("/orders/:id", { param: { id: "missing" } });
    if (missing.status !== 404) throw new Error("found");
    expect(missing.body.missing).toBe("missing");
  });

  test("the rest of a path", async () => {
    const { body } = await api.get("/files/*", { param: { "*": "a b/c.txt" } });
    expect(body).toBe("a b/c.txt");
  });

  test("a query with a default", async () => {
    expect((await api.get("/orders")).body).toEqual({ user: "ada", limit: 10 });
    expect((await api.get("/orders", { query: { limit: 5 } })).body).toEqual({ user: "ada", limit: 5 });
  });

  test("a JSON body", async () => {
    const { status, body } = await api.post("/orders", { json: { sku: "ü", quantity: 2 } });
    expect(status).toBe(201);
    expect(body).toEqual({ sku: "ü", quantity: 2, by: "ada" });
  });

  test("no body", async () => {
    const { status, body } = await api.delete("/orders/:id", { param: { id: 1 } });
    expect(status).toBe(204);
    expect(body).toBeNull();
  });

  test("an input that the schema refuses", async () => {
    const { status, body } = await api.post("/orders", { json: { sku: "", quantity: 1 } });
    expect(status).toBe(400);
    expect(body).toMatchObject({ error: "invalid json", issues: [{ path: "sku" }] });
  });

  test("an error of the domain", async () => {
    const answer = await api.post("/orders", { json: { sku: "sold-out", quantity: 1 } });
    expect(answer).toMatchObject({ ok: false, status: 409, body: { error: "sold-out is out of stock" } });
  });

  test("an unexpected error, without its message", async () => {
    const { status, body } = await api.get("/crash");
    expect(status).toBe(500);
    expect(body).toEqual({ error: "internal server error" });
  });

  test("many calls at once", async () => {
    const calls = Array.from({ length: 200 }, (_, i) =>
      i % 2
        ? api.get("/orders/:id", { param: { id: i } })
        : api.post("/orders", { json: { sku: `${i}`, quantity: 1 } }),
    );
    for (const [i, { body }] of (await Promise.all(calls)).entries()) {
      expect(body).toMatchObject(i % 2 ? { id: `${i}` } : { sku: `${i}` });
    }
  });
});

test("an empty or relative parameter doesn't reach another route", async () => {
  const api = client<typeof shop>(http("http://localhost", shop.fetch));
  for (const id of ["", ".", ".."]) {
    await expect(api.get("/orders/:id", { param: { id } })).rejects.toThrow(TypeError);
  }
});

test("HTTP sends no body for HEAD, but its length", async () => {
  const response = await fetch(webServer.url, { method: "HEAD" });
  expect(response.headers.get("content-length")).toBe("5");
  expect(await response.text()).toBe("");
});

test("a form over HTTP", async () => {
  const body = new FormData();
  body.set("name", "Ada");
  const response = await fetch(new URL("/form", webServer.url), { method: "POST", body });
  expect(await response.json()).toBe("Ada");
});

test("a reply that is too large for shared memory is an error, and the connection goes on", async () => {
  const api = client<typeof shop>(sharedMemory);
  const { status, body } = await api.get("/huge");
  expect(status).toBe(500);
  expect(body).toEqual({ error: "the reply is too large for shared memory" });
  expect((await api.get("/")).status).toBe(200);
});

test("shared memory connects again after the service restarted", async () => {
  const path = join(folder, "restart.sock");
  using connection = shm(path);
  const api = client<typeof shop>(connection);
  await expect(api.get("/")).rejects.toMatchObject({ code: "CONNECT_FAILED" });
  const first = await serveShm(shop, { path });
  expect((await api.get("/")).status).toBe(200);
  await first.stop();
  await Bun.sleep(20);
  await using _second = await serveShm(shop, { path });
  const results = await Promise.allSettled([api.get("/")]);
  if (results[0]!.status === "rejected") expect(results[0]!.reason.code).toBe("DISCONNECTED");
  expect((await api.get("/")).status).toBe(200);
});
