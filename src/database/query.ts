/** The rows that a statement gives. `count` is how many rows it gave or changed. */
export type Rows<Row> = Row[] & { readonly count: number };

type Build = (sql: Bun.SQL) => PromiseLike<any>;
type Execute = (build: Build) => Promise<any>;

/**
 * A statement, which runs once it is awaited. Until then it can also be a part of another one:
 * `` sql`SELECT * FROM users ${sql`WHERE id = ${id}`}` ``.
 */
export class Query<Result> implements Promise<Result> {
  readonly [Symbol.toStringTag] = "Query";
  readonly #build: Build;
  readonly #execute: Execute;
  #result: Promise<Result> | undefined;

  /** @internal */
  constructor(build: Build, execute: Execute) {
    this.#build = build;
    this.#execute = execute;
  }

  // biome-ignore lint/suspicious/noThenProperty: awaiting it is what runs it
  then<A = Result, B = never>(
    onDone?: ((result: Result) => A | PromiseLike<A>) | null,
    onFailed?: ((error: any) => B | PromiseLike<B>) | null,
  ): Promise<A | B> {
    this.#result ??= this.#execute(this.#build);
    return this.#result.then(onDone, onFailed);
  }

  catch<B = never>(onFailed?: ((error: any) => B | PromiseLike<B>) | null): Promise<Result | B> {
    return this.then(undefined, onFailed);
  }

  finally(onEnded?: (() => void) | null): Promise<Result> {
    return this.then().finally(onEnded);
  }

  /** @internal */
  "~build"(sql: Bun.SQL): PromiseLike<any> {
    return this.#build(sql);
  }
}

/** Values that become a part of a statement, such as the columns of a row. */
export interface SqlValues {
  readonly "~values": never;
}

/** Runs statements. What stands in `${}` is always sent as a value, never as a part of the SQL. */
export interface Sql {
  <Row = any>(strings: TemplateStringsArray, ...values: unknown[]): Query<Rows<Row>>;
  /**
   * Values for `INSERT INTO users ${sql(user)}`, `UPDATE users SET ${sql(changes, "name")}` or
   * `WHERE id IN ${sql(ids)}`. The columns to take from an object can be named after it.
   */
  (values: object, ...columns: string[]): SqlValues;
  /** Runs text as SQL, so never put anything in it that comes from a client. */
  unsafe<Row = any>(text: string, values?: unknown[]): Query<Rows<Row>>;
}

export function createSql(connection: Bun.SQL, execute: Execute): Sql {
  const isTemplate = (value: unknown): value is TemplateStringsArray =>
    Array.isArray(value) && "raw" in value;
  const sql = (first: unknown, ...rest: any[]) => {
    if (!isTemplate(first)) return (connection as any)(first, ...rest);
    return new Query((sql) => {
      const values = rest.map((value) => (value instanceof Query ? value["~build"](sql) : value));
      return sql(first, ...values);
    }, execute);
  };
  sql.unsafe = (text: string, values?: unknown[]) =>
    new Query((sql) => (values ? sql.unsafe(text, values) : sql.unsafe(text)), execute);
  return sql as Sql;
}
