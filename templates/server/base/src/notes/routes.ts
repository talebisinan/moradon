/** What of the notes can be reached, and how. */
import { App, type Channel } from "moradon";
import { z } from "zod";
import { type Note, NoteNotFound, type Notes } from "./notes.ts";

const NewNote = z.object({ text: z.string().trim().min(1).max(1000) });

export const noteRoutes = (notes: Notes, written: Channel<Note>) =>
  new App()
    .onError((error, c) => {
      if (error instanceof NoteNotFound) return c.json({ error: error.message }, 404);
    })
    .get("/", { docs: { summary: "Get the latest notes" } }, async (c) => c.json(await notes.latest()))
    .post("/", { json: NewNote, docs: { summary: "Write a note" } }, async (c) =>
      c.json(await notes.write(c.req.valid("json").text), 201),
    )
    .get("/live", { docs: { summary: "Hear of new notes as they are written" } }, (c) =>
      c.events(written.listen("written")),
    )
    .delete("/:id", { docs: { summary: "Delete a note" } }, async (c) => {
      await notes.delete(c.req.param("id"));
      return c.body(null, 204);
    });
