/** What of the notes can be reached, and how. Everyone only sees their own. */
import { App, type Channel, type User } from "moradon";
import { z } from "zod";
import { type Note, NoteNotFound, type Notes } from "./notes.ts";

const NewNote = z.object({ text: z.string().trim().min(1).max(1000) });

export const noteRoutes = (notes: Notes, written: Channel<Note>) =>
  new App<{ user: User }>()
    .onError((error, c) => {
      if (error instanceof NoteNotFound) return c.json({ error: error.message }, 404);
    })
    .get("/", { docs: { summary: "Get the latest notes" } }, async (c) =>
      c.json(await notes.latest(c.get("user").id)),
    )
    .post("/", { json: NewNote, docs: { summary: "Write a note" } }, async (c) => {
      const { text } = c.req.valid("json");
      return c.json(await notes.write(c.get("user").id, text), 201);
    })
    .get("/live", { docs: { summary: "Hear of new notes as they are written" } }, (c) =>
      c.events(written.listen(c.get("user").id)),
    )
    .delete("/:id", { docs: { summary: "Delete a note" } }, async (c) => {
      await notes.delete(c.get("user").id, c.req.param("id"));
      return c.body(null, 204);
    });
