/** The notes themselves. Nothing here knows about requests or SQL. */
export interface Note {
  readonly id: number;
  readonly text: string;
}

export class NoteNotFound extends Error {
  constructor(readonly id: number) {
    super(`there is no note ${id}`);
  }
}

export interface NoteRepository {
  add(text: string): Note;
  find(id: number): Note | undefined;
  list(): Note[];
}

export class Notes {
  readonly #repository: NoteRepository;

  constructor(repository: NoteRepository) {
    this.#repository = repository;
  }

  write(text: string): Note {
    return this.#repository.add(text);
  }

  read(id: number): Note {
    const note = this.#repository.find(id);
    if (!note) throw new NoteNotFound(id);
    return note;
  }

  all(): Note[] {
    return this.#repository.list();
  }
}
