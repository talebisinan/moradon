/** Emails a reminder shortly before a booking starts. */
import type { Jobs, Mailer } from "moradon";
import type { Booking, BookingRepository, Person } from "./bookings.ts";

const MINUTES_BEFORE = 15;

export function reminders(jobs: Jobs, mailer: Mailer, bookings: BookingRepository) {
  const reminder = jobs.define("reminder", async ({ id, email }: { id: string; email: string }) => {
    const booking = await bookings.find(id);
    if (!booking) return; // it was cancelled in the meantime
    await mailer.send({
      to: email,
      subject: `Soon: ${booking.title}`,
      text: `"${booking.title}" starts at ${booking.startsAt.toISOString()} in room ${booking.roomId}.`,
    });
  });

  return ({ id, startsAt }: Booking, { email }: Person) => {
    const delaySeconds = (startsAt.getTime() - Date.now()) / 1000 - MINUTES_BEFORE * 60;
    return reminder.add({ id, email }, { delaySeconds: Math.max(0, delaySeconds) });
  };
}
