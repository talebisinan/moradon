import { App } from "moradon";
import { z } from "zod";

const NewBook = z.object({ title: z.string().min(1) });

const app = new App()
  .get("/books/:id", (c) => c.json({ id: c.req.param("id") }))
  .post("/books", { json: NewBook }, (c, { json }) => {
    return c.json({ title: json.title }, 201);
  });

export default app;
