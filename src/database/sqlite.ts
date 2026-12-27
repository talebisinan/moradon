import { type Statement as Prepared, Database as SqliteFile } from "bun:sqlite";

/** How many statements to keep ready, which is more than an app usually has. Lists of any length make new ones. */
const MAX_PREPARED = 500;

type Row = Record<string, unknown>;
type Result = unknown[] & { count: number };

/** What `sql(…)` stands for, which depends on where in a statement it is. */
class Values {
  constructor(
    readonly value: unknown,
    readonly columns: readonly string[],
  ) {}
}

/** A statement, which runs once it is awaited, or becomes a part of another one. */
class SqliteStatement implements PromiseLike<Result> {
  constructor(
    readonly connection: SqliteConnection,
    readonly strings: readonly string[],
    readonly values: readonly unknown[],
    /** Whether the text can have several statements, and is written with its own `?`. */
    readonly isUnsafe: boolean,
  ) {}

  // biome-ignore lint/suspicious/noThenProperty: awaiting it is what runs it
  then<A = Result, B = never>(
    onDone?: ((result: Result) => A | PromiseLike<A>) | null,
    onFailed?: ((error: any) => B | PromiseLike<B>) | null,
  ): Promise<A | B> {
    return new Promise<Result>((resolve) => resolve(this.connection.run(this))).then(onDone, onFailed);
  }

  catch<B = never>(onFailed: (error: any) => B | PromiseLike<B>): Promise<Result | B> {
    return this.then(undefined, onFailed);
  }
}

/** Comments, and what may have a semicolon in it. */
const QUOTED = /'(?:[^']|'')*'|"(?:[^"]|"")*"|`[^`]*`|\[[^\]]*\]|--[^\n]*|\/\*[\s\S]*?\*\//g;
const hasSeveral = (text: string) =>
  text.includes(";") && /;\s*\S/.test(text.replace(QUOTED, (part) => (/^(--|\/\*)/.test(part) ? " " : "x")));

const IS_SELECT = /^\s*SELECT\b/i;
const KEYWORDS = /\b(?:INSERT|REPLACE|UPDATE|SET|IN|SELECT|FROM|WHERE|VALUES)\b/gi;

/** Quotes a name, or each part of one such as `users.id`. */
const quote = (name: string) => `"${name.replaceAll('"', '""').replaceAll(".", '"."')}"`;
const isObject = (value: unknown): value is Row => typeof value === "object" && value !== null;

/** The text of templates that only have plain values, which are most. */
const plainTexts = new WeakMap<readonly string[], string>();

/**
 * A SQLite file, by `bun:sqlite`. It understands the same templates as Bun's `SQL`, but keeps statements prepared,
 * which makes short ones several times faster. Statements run at once, and block this thread as they do in `SQL`.
 */
export class SqliteConnection {
  /** Makes statements as Bun's `SQL` does, with the parts of it that `Database` needs. */
  readonly sql: Bun.SQL;
  readonly #path: string;
  readonly #isReadOnly: boolean;
  #file: OpenFile | undefined;
  /** Sees what is committed, for those who read while a transaction is under way. */
  #reader: OpenFile | undefined;

  constructor(path: string, isReadOnly = false) {
    this.#path = path;
    this.#isReadOnly = isReadOnly;
    const sql = (first: unknown, ...rest: any[]) =>
      Array.isArray(first) && "raw" in first
        ? new SqliteStatement(this, first, rest, false)
        : new Values(first, rest);
    sql.unsafe = (text: string, values: unknown[] = []) => new SqliteStatement(this, [text], values, true);
    this.sql = sql as unknown as Bun.SQL;
  }

  /** @internal */
  run(statement: SqliteStatement): Result {
    this.#file ??= new OpenFile(this.#path, this.#isReadOnly);
    return this.#file.run(statement);
  }

  /**
   * Runs a statement beside a transaction if it only reads, as others would see the data. It gives nothing if
   * that isn't possible, and then the statement has to wait.
   */
  readAside(build: (sql: Bun.SQL) => PromiseLike<any>): Result | undefined {
    if (this.#path === ":memory:") return undefined;
    const statement: unknown = build(this.sql);
    if (!(statement instanceof SqliteStatement) || !IS_SELECT.test(statement.strings[0]!)) return undefined;
    try {
      this.#reader ??= new OpenFile(this.#path, true);
      return this.#reader.run(statement);
    } catch {
      // Such as for a table that only the other connection has. If the statement is wrong, it fails there too.
      return undefined;
    }
  }

  close(): void {
    this.#file?.close();
    this.#reader?.close();
  }
}

interface Ready {
  readonly statement: Prepared<Row, any[]>;
  readonly givesRows: boolean;
}

class OpenFile {
  readonly #file: SqliteFile;
  /** The one that was used last is the last one. */
  readonly #ready = new Map<string, Ready>();

  constructor(path: string, isReadOnly: boolean) {
    this.#file = new SqliteFile(path, isReadOnly ? { readonly: true } : { readwrite: true, create: true });
  }

  run(statement: SqliteStatement): Result {
    const { strings, values, isUnsafe } = statement;
    if (isUnsafe && values.length === 0 && hasSeveral(strings[0]!)) {
      return toResult([], this.#file.run(strings[0]!).changes);
    }
    const parameters: unknown[] = [];
    let text = isUnsafe ? undefined : plainTexts.get(strings);
    if (text !== undefined && !values.some(isPart)) for (const value of values) addValue(parameters, value);
    else {
      text = write(statement, "", parameters);
      if (!isUnsafe && !values.some(isPart)) plainTexts.set(strings, text);
    }
    const { statement: prepared, givesRows } = this.#prepare(text);
    if (!givesRows) return toResult([], prepared.run(...parameters).changes);
    const rows = prepared.all(...parameters);
    return toResult(rows, rows.length);
  }

  close(): void {
    for (const { statement } of this.#ready.values()) statement.finalize();
    this.#ready.clear();
    this.#file.close();
  }

  #prepare(text: string): Ready {
    let ready = this.#ready.get(text);
    if (ready) this.#ready.delete(text);
    else {
      const statement = this.#file.prepare<Row, any[]>(text);
      ready = { statement, givesRows: statement.columnNames.length > 0 };
      if (this.#ready.size >= MAX_PREPARED) {
        const [oldest, { statement: old }] = this.#ready.entries().next().value!;
        this.#ready.delete(oldest);
        old.finalize();
      }
    }
    this.#ready.set(text, ready);
    return ready;
  }
}

/** The count isn't one of the rows, so it doesn't show up among them. */
const toResult = (rows: unknown[], count: number) =>
  Object.defineProperty(rows, "count", { value: count, writable: true, configurable: true }) as Result;

const isPart = (value: unknown) => value instanceof SqliteStatement || value instanceof Values;

function addValue(parameters: unknown[], value: unknown): void {
  if (value instanceof ArrayBuffer) value = new Uint8Array(value);
  // `bun:sqlite` would take the items of a list for several values, and an object for names.
  if (
    typeof value === "function" ||
    typeof value === "symbol" ||
    (isObject(value) && !ArrayBuffer.isView(value))
  ) {
    throw new TypeError(
      "a value for SQLite has to be a string, a number, a bigint, a boolean, bytes or null",
    );
  }
  parameters.push(value ?? null);
}

/** Adds a statement to a text, with a `?` for each value. */
function write(
  { strings, values, isUnsafe }: SqliteStatement,
  before: string,
  parameters: unknown[],
): string {
  if (isUnsafe) {
    for (const value of values) addValue(parameters, value);
    return before + strings[0];
  }
  let text = before + strings[0];
  for (const [i, value] of values.entries()) {
    if (value instanceof SqliteStatement) text = write(value, text, parameters);
    else if (value instanceof Values) text += writeValues(value, text, parameters);
    else {
      addValue(parameters, value);
      text += "?";
    }
    text += strings[i + 1];
  }
  return text;
}

/** Writes `sql(…)` in the way that suits the keyword before it. */
function writeValues({ value, columns }: Values, before: string, parameters: unknown[]): string {
  if (typeof value === "string") return [value, ...columns].map(quote).join(", ");
  const add = (value: unknown) => {
    addValue(parameters, value);
    return "?";
  };
  const keyword = before.match(KEYWORDS)?.at(-1)?.toUpperCase();
  const items: unknown[] = Array.isArray(value) ? value : [value];
  if (keyword === "IN" || (Array.isArray(value) && !items.some(isObject))) {
    const [column] = columns;
    return `(${items.map((item) => add(column !== undefined && isObject(item) ? item[column] : item)).join(", ")})`;
  }
  const rows = items as Row[];
  if (rows.length === 0 || !rows.every(isObject))
    throw new TypeError("sql() needs an object or a list of them");
  // A column that is nowhere set keeps what the table has for it.
  const names = columns.length > 0 ? columns : [...new Set(rows.flatMap((row) => Object.keys(row)))];
  const used = names.filter((name) => rows.some((row) => row[name] !== undefined));
  if (used.length === 0) throw new TypeError("sql() needs at least one column with a value");
  if (keyword === "SET" || keyword === "UPDATE") {
    const changes = used.map((name) => `${quote(name)} = ${add(rows[0]![name])}`).join(", ");
    return keyword === "SET" ? changes : `SET ${changes}`;
  }
  const lines = rows.map((row) => `(${used.map((name) => add(row[name])).join(", ")})`);
  return `(${used.map(quote).join(", ")}) VALUES ${lines.join(", ")}`;
}
