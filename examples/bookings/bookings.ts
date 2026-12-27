/** The rules for bookings. Nothing here knows about requests, SQL or email. */
import type { Database } from "moradon";

export interface NewBooking {
  readonly roomId: string;
  readonly title: string;
  readonly startsAt: Date;
  readonly endsAt: Date;
}

export interface Booking extends NewBooking {
  readonly id: string;
  readonly userId: string;
}

export interface Person {
  readonly id: string;
  readonly email: string;
}

export interface BookingRepository {
  /** Has others who book this room wait until the transaction is over. Returns false if there is no such room. */
  lockRoom(roomId: string): Promise<boolean>;
  /** All bookings of a room that have any time in common with this one. */
  between(roomId: string, from: Date, to: Date): Promise<Booking[]>;
  find(id: string): Promise<Booking | undefined>;
  add(booking: Booking): Promise<void>;
  remove(id: string): Promise<void>;
}

export class RoomNotFound extends Error {
  constructor(id: string) {
    super(`there is no room ${id}`);
  }
}

export class BookingNotFound extends Error {
  constructor(id: string) {
    super(`there is no booking ${id}`);
  }
}

export class RoomTaken extends Error {
  constructor() {
    super("the room is taken at that time");
  }
}

export class NotYours extends Error {
  constructor() {
    super("only the person who made a booking can cancel it");
  }
}

export interface BookingsOptions {
  readonly database: Pick<Database, "transaction">;
  readonly bookings: BookingRepository;
  /** Runs in the same transaction as the booking. */
  readonly onBooked: (booking: Booking, person: Person) => Promise<unknown>;
}

export class Bookings {
  readonly #options: BookingsOptions;

  constructor(options: BookingsOptions) {
    this.#options = options;
  }

  book(wanted: NewBooking, person: Person): Promise<Booking> {
    const { database, bookings, onBooked } = this.#options;
    return database.transaction(async () => {
      if (!(await bookings.lockRoom(wanted.roomId))) throw new RoomNotFound(wanted.roomId);
      const others = await bookings.between(wanted.roomId, wanted.startsAt, wanted.endsAt);
      if (others.length > 0) throw new RoomTaken();

      const booking = { ...wanted, id: crypto.randomUUID(), userId: person.id };
      await bookings.add(booking);
      await onBooked(booking, person);
      return booking;
    });
  }

  async cancel(id: string, person: Person): Promise<void> {
    const { bookings } = this.#options;
    const booking = await bookings.find(id);
    if (!booking) throw new BookingNotFound(id);
    if (booking.userId !== person.id) throw new NotYours();
    await bookings.remove(id);
  }

  list(roomId: string, from: Date, to: Date): Promise<Booking[]> {
    return this.#options.bookings.between(roomId, from, to);
  }
}
