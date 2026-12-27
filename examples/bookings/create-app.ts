/** Puts the parts together. Tests call this with a database and a mailer of their own. */
import { Accounts, App, type Database, Jobs, type Mailer } from "moradon";
import { Bookings } from "./bookings.ts";
import { reminders } from "./reminder.ts";
import { bookingRoutes } from "./routes.ts";
import { SqlBookings } from "./sql-bookings.ts";

export interface Parts {
  readonly database: Database;
  readonly mailer: Mailer;
  readonly origin: string;
}

export function createApp({ database, mailer, origin }: Parts) {
  const jobs = new Jobs({ database });
  const accounts = new Accounts({ database, jobs, mailer, origin });
  const repository = new SqlBookings(database);
  const bookings = new Bookings({
    database,
    bookings: repository,
    onBooked: reminders(jobs, mailer, repository),
  });

  const app = new App()
    .with(database)
    .with(jobs)
    .docs("/docs", { title: "Room bookings" })
    .route("/account", accounts.routes)
    .use(accounts.required) // everything after this needs a login
    .route("/bookings", bookingRoutes(bookings));
  return { app, accounts, jobs };
}
