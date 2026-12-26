import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serveOnThreads } from "shm-transport";
import { client } from "../src/client.ts";
import { shm } from "../src/shm/index.ts";
import type { shop } from "./fixtures/shop.ts";

test("an app is served by several threads", async () => {
  const folder = mkdtempSync(join(tmpdir(), "moradon-"));
  const path = join(folder, "shop.sock");
  {
    await using _server = await serveOnThreads({
      path,
      threads: 2,
      service: new URL("./fixtures/shop-service.ts", import.meta.url),
    });
    using one = shm(path);
    using two = shm(path);
    const answers = await Promise.all(
      [one, two].map((connection) => client<typeof shop>(connection).get("/")),
    );
    expect(answers.map(({ body }) => body)).toEqual(["hello", "hello"]);
  }
  rmSync(folder, { recursive: true });
});
