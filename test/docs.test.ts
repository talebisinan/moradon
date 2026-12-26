import { describe, expect, test } from "bun:test";
import * as v from "valibot";
import { z } from "zod";
import { Accounts, App, Database } from "../src/index.ts";

interface Tree {
  readonly name: string;
  readonly children: Tree[];
}
const Tree: z.ZodType<Tree> = z.object({ name: z.string(), children: z.lazy(() => z.array(Tree)) });
const Note = z.object({ id: z.string(), text: z.string() });

const notes = new App()
  .get(
    "/:id",
    { docs: { summary: "Get a note", replies: { 200: Note, 404: "There is no such note" } } },
    (c) => c.json({ id: c.req.param("id"), text: "" }),
  )
  .post("/", { json: z.object({ text: z.string().min(1) }) }, (c) => c.json(c.req.valid("json").text, 201))
  .get("/", { query: z.object({ page: z.coerce.number().optional(), q: z.string() }) }, (c) => c.json([]))
  .get("/secret", { docs: false }, (c) => c.text(""));

const app = new App()
  .route("/api/notes", notes)
  .post("/trees", { json: Tree }, (c) => c.json(1))
  .post("/dates", { json: z.object({ at: z.date() }) }, (c) => c.json(1))
  .post("/valibot", { json: v.object({ a: v.string() }) }, (c) => c.json(1))
  .ws("/chat", { receive: z.object({ say: z.string() }) }, () => ({}))
  .docs("/docs", { title: "Notes <1>", description: "All of it" })
  .get("/files/*", (c) => c.text("later"));

const load = async (from: Pick<App<any, any, any>, "request">, path = "/docs/openapi.json") =>
  (await from.request(path)).json() as Promise<any>;

describe("the OpenAPI document", () => {
  test("has the routes with their inputs and replies", async () => {
    const { openapi, info, servers, paths } = await load(app);
    expect(openapi).toBe("3.1.1");
    expect(info).toEqual({ title: "Notes <1>", version: "1", description: "All of it" });
    expect(servers).toEqual([{ url: "/" }]);
    expect(Object.keys(paths).sort()).toEqual([
      "/api/notes",
      "/api/notes/{id}",
      "/chat",
      "/dates",
      "/files/{path}",
      "/trees",
      "/valibot",
    ]);
    const get = paths["/api/notes/{id}"].get;
    expect(get).toMatchObject({ operationId: "getApiNotesId", summary: "Get a note", tags: ["notes"] });
    expect(get.parameters).toEqual([{ name: "id", in: "path", required: true, schema: { type: "string" } }]);
    expect(get.responses[200].content["application/json"].schema.properties).toHaveProperty("text");
    expect(get.responses[404]).toEqual({ description: "There is no such note" });
    expect(get.responses).not.toHaveProperty("400");

    const { get: list, post } = paths["/api/notes"];
    expect(list.parameters).toEqual([
      { name: "page", in: "query", required: false, schema: { type: "number" } },
      { name: "q", in: "query", required: true, schema: { type: "string" } },
    ]);
    const { schema } = post.requestBody.content["application/json"];
    expect(schema).toMatchObject({ required: ["text"], properties: { text: { minLength: 1 } } });
    expect(post.responses).toHaveProperty("400");
    expect(paths["/chat"].get["x-websocket"].receive.properties).toHaveProperty("say");
  });

  test("keeps schemas that refer to themselves valid", async () => {
    const { paths, components } = await load(app);
    const { schema } = paths["/trees"].post.requestBody.content["application/json"];
    const text = JSON.stringify({ schema, components });
    const references = [...text.matchAll(/"\$ref":"([^"]+)"/g)].map(([, reference]) => reference!);
    expect(references.length).toBeGreaterThan(1);
    for (const reference of references) {
      const name = reference.replace("#/components/schemas/", "");
      expect(Object.keys(components.schemas)).toContain(name);
      expect(name).toMatch(/^[\w.-]+$/);
    }
  });

  test("says so where a schema can't be described", async () => {
    const { paths } = await load(app);
    const words = (path: string) =>
      paths[path].post.requestBody.content["application/json"].schema.description;
    expect(words("/dates")).toContain("can't be described");
    expect(words("/valibot")).toContain("valibot");
  });

  test("knows where the app is mounted, and who may see it", async () => {
    const guarded = new App()
      .use((c, next) => (c.req.header("x-admin") ? next() : c.json({ error: "no" }, 403)))
      .get("/a", (c) => c.text(""))
      .docs("/docs", { title: "Admin" });
    const outer = new App().route("/admin", guarded);
    expect((await outer.request("/admin/docs")).status).toBe(403);
    const reply = await outer.request("/admin/docs/openapi.json", { headers: { "x-admin": "1" } });
    const { servers, paths } = (await reply.json()) as any;
    expect([servers, Object.keys(paths)]).toEqual([[{ url: "/admin" }], ["/a"]]);
  });

  test("describes all routes of accounts", async () => {
    await using database = new Database("sqlite://:memory:");
    const mailer = { send: async () => {} };
    const accounts = new Accounts({ database, mailer, origin: "http://localhost" });
    const { paths } = await load(
      new App().route("/api/account", accounts.routes).docs("/docs", { title: "Accounts" }),
    );
    const operations = Object.values(paths).flatMap((methods: any) => Object.values(methods)) as any[];
    expect(operations).toHaveLength(12);
    for (const { summary } of operations) expect(summary).toBeString();
  });
});

test("the page and its files are there, and names in it are only text", async () => {
  const page = await app.request("/docs");
  expect(page.headers.get("content-type")).toStartWith("text/html");
  const html = await page.text();
  expect(html).toContain("<title>Notes &lt;1&gt;</title>");
  for (const [, path] of html.matchAll(/(?:src|href)="(\/[^"]+)"/g)) {
    const file = await app.request(path!);
    expect(file.status).toBe(200);
    expect(file.headers.get("content-type")).toMatch(/^text\/(css|javascript)/);
  }
});
