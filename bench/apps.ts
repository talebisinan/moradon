/** The same two routes in each framework: a parameter, and a JSON body that Zod checks. */
import { Elysia } from "elysia";
import { Hono } from "hono";
import { validator } from "hono/validator";
import type { Service } from "shm-transport";
import { z } from "zod";
import { App } from "../src/index.ts";
import { readRequest, writeResponse } from "../src/shm/envelope.ts";
import { shmService } from "../src/shm/index.ts";

type Fetch = (request: Request) => Response | Promise<Response>;

const Order = z.object({ sku: z.string(), quantity: z.number().int(), notes: z.array(z.string()) });
const userOf = (id: string) => ({ id, name: "Ada Lovelace", email: "ada@example.com", admin: true });

const moradon = new App()
  .get("/users/:id", (c) => c.json(userOf(c.req.param("id"))))
  .post("/orders", { json: Order }, (c) => c.json(c.req.valid("json"), 201));

const checkOrder = validator("json", (value, c) => {
  const result = Order.safeParse(value);
  return result.success ? result.data : c.json({ error: "invalid" }, 400);
});
const hono = new Hono()
  .get("/users/:id", (c) => c.json(userOf(c.req.param("id"))))
  .post("/orders", checkOrder, (c) => c.json(c.req.valid("json"), 201));

const elysia = new Elysia()
  .get("/users/:id", ({ params }) => userOf(params.id))
  .post("/orders", ({ body, status }) => status(201, body), { body: Order });

export const FETCHES: Record<string, Fetch> = {
  moradon: moradon.fetch,
  hono: (request) => hono.fetch(request),
  elysia: (request) => elysia.fetch(request),
};

/** Carries any app that has a `fetch` over shared memory, by making a `Request` and reading the `Response`. */
function fetchService(fetch: Fetch): Service {
  return {
    borrowRequests: true,
    handler: async (bytes) => {
      const { method, target, headers, body } = readRequest(bytes);
      const response = await fetch(
        new Request(`http://localhost${target}`, { method, headers, body: body as string | null }),
      );
      const text = await response.text();
      return writeResponse({ status: response.status, headers: response.headers, body: text }).slice();
    },
  };
}

export const SERVICES: Record<string, Service> = {
  moradon: shmService(moradon),
  hono: fetchService(FETCHES.hono!),
  elysia: fetchService(FETCHES.elysia!),
};
