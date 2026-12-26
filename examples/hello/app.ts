import { App } from "moradon";
import { z } from "zod";

const Greeting = z.object({ name: z.string().min(1) });

export default new App()
  .get("/", (c) => c.text("Hello!"))
  .post("/greetings", { json: Greeting }, (c) => {
    const { name } = c.req.valid("json");
    return c.json({ message: `Hello, ${name}!` }, 201);
  });
