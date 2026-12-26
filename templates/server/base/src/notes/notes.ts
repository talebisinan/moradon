/** The domain. It knows nothing of requests or SQL, so it can be tested and changed on its own. */
export interface Note {
  readonly id: string;
  readonly text: string;
  /** In milliseconds since 1970. */
  readonly writtenAt: number;
}

export class NoteNotFound extends Error {
  constructor(id: string) {
    super(`there is no note ${id}`);
  }
}

export interface NoteRepository {
  add(note: Note): Promise<void>;
  /** Gives the last notes, the newest first. */
  latest(count: number): Promise<Note[]>;
  /** Tells whether there was one. */
  delete(id: string): Promise<boolean>;
}

const MAX_SHOWN = 100;

export class Notes {
  readonly #repository: NoteRepository;
  readonly #onWritten: (note: Note) => void;

  /** Calls the listener for each new note, once it is kept. */
  constructor(repository: NoteRepository, onWritten: (note: Note) => void = () => {}) {
    this.#repository = repository;
    this.#onWritten = onWritten;
  }

  async write(text: string): Promise<Note> {
    const note = { id: crypto.randomUUID(), text, writtenAt: Date.now() };
    await this.#repository.add(note);
    this.#onWritten(note);
    return note;
  }

  latest(): Promise<Note[]> {
    return this.#repository.latest(MAX_SHOWN);
  }

  async delete(id: string): Promise<void> {
    if (!(await this.#repository.delete(id))) throw new NoteNotFound(id);
  }
}
