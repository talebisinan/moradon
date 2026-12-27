import { client, http } from "moradon/client";
import type app from "./routes.ts";

const api = client<typeof app>(http("http://localhost:3000"));

const response = await api.post("/books", {
  json: { title: "Dune" }, // checked by TypeScript
});
if (response.ok) console.log(response.body.title);
