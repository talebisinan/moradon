/** The routes: which parts of the notes can be reached, and how. */
import { App } from "moradon";
import { z } from "zod";
import { NoteNotFound, type Notes } from "./notes.ts";

const Id = z.object({ id: z.coerce.number<number | string>().int() });
const NewNote = z.object({ text: z.string().min(1) });

export const noteRoutes = (notes: Notes) =>
  new App()
    .onError((error, c) => {
      if (error instanceof NoteNotFound) return c.json({ error: error.message }, 404);
    })
    .get("/notes", (c) => c.json(notes.all()))
    .get("/notes/:id", { param: Id }, (c) => c.json(notes.read(c.req.valid("param").id)))
    .post("/notes", { json: NewNote }, (c) => c.json(notes.write(c.req.valid("json").text), 201));

export type NotesApp = ReturnType<typeof noteRoutes>;
