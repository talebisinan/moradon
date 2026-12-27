import { App } from "moradon";
import { z } from "zod";

const Greeting = z.object({ name: z.string().min(1) });

export default new App()
  .get("/", (c) => c.text("Hello!"))
  .post("/greetings", { json: Greeting }, (c, { json }) => c.json({ message: `Hello, ${json.name}!` }, 201));
