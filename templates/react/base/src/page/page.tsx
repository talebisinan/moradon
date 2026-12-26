import { client, http } from "moradon/client";
import { type FormEvent, useEffect, useState } from "react";
import type { MyApp } from "../create-app.ts";
import type { Note } from "../notes/notes.ts";

const api = client<MyApp>(http(location.origin));

/** The notes, with those that anyone writes while the page is open. */
function useNotes() {
  const [notes, setNotes] = useState<readonly Note[]>([]);

  const load = async () => {
    const { ok, body } = await api.get("/api/notes");
    if (ok) setNotes(body);
  };

  useEffect(() => {
    const live = new EventSource("/api/notes/live");
    // This also happens when it connects again, and there may be notes that it missed.
    live.onopen = load;
    live.onmessage = ({ data }) => {
      const note: Note = JSON.parse(data);
      setNotes((notes) => [note, ...notes.filter(({ id }) => id !== note.id)]);
    };
    return () => live.close();
  }, []);

  return {
    notes,
    write: (text: string) => api.post("/api/notes", { json: { text } }),
    remove: async (id: string) => {
      await api.delete("/api/notes/:id", { param: { id } });
      await load();
    },
  };
}

export function Page() {
  const { notes, write, remove } = useNotes();
  const [text, setText] = useState("");

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const { ok } = await write(text);
    if (ok) setText("");
  };

  return (
    <>
      <h1>my-app</h1>
      <form onSubmit={submit}>
        <input
          aria-label="New note"
          value={text}
          onChange={(event) => setText(event.target.value)}
          maxLength={1000}
          required
        />
        <button type="submit">Add</button>
      </form>
      <ul>
        {notes.map(({ id, text }) => (
          <li key={id}>
            {text}
            <button type="button" onClick={() => remove(id)}>
              Delete
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}
