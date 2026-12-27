import type { Database, Sql } from "moradon";
import type { Check, CheckRepository } from "./monitor.ts";

interface Row {
  readonly url: string;
  readonly checked_at: string;
  readonly is_up: number;
  readonly milliseconds: number;
}

export class SqlChecks implements CheckRepository {
  readonly #sql: Sql;

  constructor({ sql }: Database) {
    this.#sql = sql;
  }

  async add({ url, checkedAt, isUp, milliseconds }: Check): Promise<void> {
    const id = crypto.randomUUID();
    await this
      .#sql`INSERT INTO checks ${this.#sql({ id, url, checked_at: checkedAt, is_up: isUp ? 1 : 0, milliseconds })}`;
  }

  async latest(url: string, count: number): Promise<Check[]> {
    const rows = await this.#sql<Row>`
      SELECT * FROM checks WHERE url = ${url} ORDER BY checked_at DESC LIMIT ${count}`;
    return rows.map((row) => ({
      url: row.url,
      checkedAt: row.checked_at,
      isUp: row.is_up === 1,
      milliseconds: row.milliseconds,
    }));
  }
}
