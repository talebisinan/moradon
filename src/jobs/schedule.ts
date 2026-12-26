/** When to do something again and again. */
export type Schedule =
  | { readonly minutes: number }
  | {
      /** Minute, hour, day, month and day of the week, such as `0 3 * * *` for each day at 3. */
      readonly cron: string;
      /** Such as `Europe/Berlin`. By default it is `UTC`. */
      readonly timeZone?: string;
    };

/** Gives when it is time again after a moment, in milliseconds since 1970. */
export function nextTime(schedule: Schedule, after: number): number {
  if ("minutes" in schedule) return after + schedule.minutes * 60_000;
  const next = Bun.cron.parse(schedule.cron, after, { tz: schedule.timeZone ?? "UTC" });
  if (!next) throw new TypeError(`"${schedule.cron}" never comes`);
  return next.getTime();
}

/** Throws an error if it makes no sense. */
export function checkSchedule(schedule: Schedule): void {
  if ("minutes" in schedule && !(schedule.minutes > 0)) {
    throw new TypeError("a schedule needs more than 0 minutes");
  }
  nextTime(schedule, Date.now());
}
