/** The routes: which parts of the notes can be reached, and how. */
import { App } from "moradon";
import { z } from "zod";
import { NoteNotFound, type Notes } from "./notes.ts";

const Id = z.object({ id: z.coerce.number<number | string>().int() });
const NewNote = z.object({ text: z.string().min(1) });

export const noteRoutes = (notes: Notes) =>
  new App()
    .onError(NoteNotFound, 404)
    .get("/notes", (c) => c.json(notes.all()))
    .get("/notes/:id", { param: Id }, (c, { param }) => c.json(notes.read(param.id)))
    .post("/notes", { json: NewNote }, (c, { json }) => c.json(notes.write(json.text), 201));

export type NotesApp = ReturnType<typeof noteRoutes>;
