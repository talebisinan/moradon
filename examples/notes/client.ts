/** Another service that uses the notes, over both connections. Run it while main.ts runs. */
import { client, http } from "moradon/client";
import { shm } from "moradon/shm";
import type { NotesApp } from "./routes.ts";

using sharedMemory = shm(process.env.NOTES_SOCKET ?? "/tmp/notes.sock");
const web = http(process.env.NOTES_URL ?? "http://localhost:3000");

for (const connection of [sharedMemory, web]) {
  const api = client<NotesApp>(connection);
  const written = await api.post("/notes", { json: { text: "buy milk" } });
  if (!written.ok) throw new Error(`status ${written.status}`);
  const read = await api.get("/notes/:id", { param: { id: written.body.id } });
  console.log(read.status, read.body);
}
