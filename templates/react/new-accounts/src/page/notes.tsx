import { type FormEvent, useEffect, useState } from "react";
import type { Note } from "../notes/notes.ts";
import { api } from "./api.ts";

/** The user's notes, with those that are written elsewhere while the page is open. */
function useNotes(onLoggedOut: () => void) {
  const [notes, setNotes] = useState<readonly Note[]>([]);

  const load = async () => {
    const answer = await api.get("/api/notes");
    if (answer.ok) setNotes(answer.body);
  };

  useEffect(() => {
    const live = new EventSource("/api/notes/live");
    // This also happens when it connects again, and there may be notes that it missed.
    live.onopen = load;
    live.onmessage = ({ data }) => {
      const note: Note = JSON.parse(data);
      setNotes((notes) => [note, ...notes.filter(({ id }) => id !== note.id)]);
    };
    // It connects again by itself, unless the server refuses it.
    live.onerror = () => {
      if (live.readyState === EventSource.CLOSED) onLoggedOut();
    };
    return () => live.close();
  }, [onLoggedOut]);

  return {
    notes,
    write: (text: string) => api.post("/api/notes", { json: { text } }),
    remove: async (id: string) => {
      await api.delete("/api/notes/:id", { param: { id } });
      await load();
    },
  };
}

export function NotesView({ onLoggedOut }: { readonly onLoggedOut: () => void }) {
  const { notes, write, remove } = useNotes(onLoggedOut);
  const [text, setText] = useState("");

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const { ok } = await write(text);
    if (ok) setText("");
  };

  return (
    <>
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
