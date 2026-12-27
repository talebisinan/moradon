import type { Database, Sql } from "moradon";
import type { Booking, BookingRepository } from "./bookings.ts";

interface Row {
  readonly id: string;
  readonly room_id: string;
  readonly user_id: string;
  readonly title: string;
  readonly starts_at: string;
  readonly ends_at: string;
}

const toBooking = (row: Row): Booking => ({
  id: row.id,
  roomId: row.room_id,
  userId: row.user_id,
  title: row.title,
  startsAt: new Date(row.starts_at),
  endsAt: new Date(row.ends_at),
});

export class SqlBookings implements BookingRepository {
  readonly #sql: Sql;

  constructor({ sql }: Database) {
    this.#sql = sql;
  }

  /** The database keeps a changed row locked until the transaction ends, so a second booking waits here. */
  async lockRoom(roomId: string): Promise<boolean> {
    const { count } = await this.#sql`UPDATE rooms SET version = version + 1 WHERE id = ${roomId}`;
    return count > 0;
  }

  async between(roomId: string, from: Date, to: Date): Promise<Booking[]> {
    const rows = await this.#sql<Row>`
      SELECT * FROM bookings
      WHERE room_id = ${roomId} AND starts_at < ${to.toISOString()} AND ends_at > ${from.toISOString()}
      ORDER BY starts_at`;
    return rows.map(toBooking);
  }

  async find(id: string): Promise<Booking | undefined> {
    const [row] = await this.#sql<Row>`SELECT * FROM bookings WHERE id = ${id}`;
    return row && toBooking(row);
  }

  async add({ id, roomId, userId, title, startsAt, endsAt }: Booking): Promise<void> {
    await this.#sql`INSERT INTO bookings ${this.#sql({
      id,
      room_id: roomId,
      user_id: userId,
      title,
      starts_at: startsAt.toISOString(),
      ends_at: endsAt.toISOString(),
    })}`;
  }

  async remove(id: string): Promise<void> {
    await this.#sql`DELETE FROM bookings WHERE id = ${id}`;
  }
}
