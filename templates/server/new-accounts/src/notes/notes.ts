/** The domain. It knows nothing of requests or SQL, so it can be tested and changed on its own. */
export interface Note {
  readonly id: string;
  readonly ownerId: string;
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
  /** Gives someone's last notes, the newest first. */
  latest(ownerId: string, count: number): Promise<Note[]>;
  /** Tells whether the owner had such a note. */
  delete(ownerId: string, id: string): Promise<boolean>;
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

  async write(ownerId: string, text: string): Promise<Note> {
    const note = { id: crypto.randomUUID(), ownerId, text, writtenAt: Date.now() };
    await this.#repository.add(note);
    this.#onWritten(note);
    return note;
  }

  latest(ownerId: string): Promise<Note[]> {
    return this.#repository.latest(ownerId, MAX_SHOWN);
  }

  async delete(ownerId: string, id: string): Promise<void> {
    if (!(await this.#repository.delete(ownerId, id))) throw new NoteNotFound(id);
  }
}
