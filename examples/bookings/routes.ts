import { App, type User } from "moradon";
import { z } from "zod";
import { BookingNotFound, type Bookings, NotYours, RoomNotFound, RoomTaken } from "./bookings.ts";

const Time = z.iso.datetime({ offset: true });

const NewBooking = z
  .object({ roomId: z.string(), title: z.string().trim().min(1).max(100), startsAt: Time, endsAt: Time })
  .refine(({ startsAt, endsAt }) => Date.parse(startsAt) < Date.parse(endsAt), {
    path: ["endsAt"],
    message: "has to be after startsAt",
  });

const Period = z.object({ roomId: z.string(), from: Time, to: Time });

export const bookingRoutes = (bookings: Bookings) =>
  new App<{ user: User }>()
    .onError(RoomNotFound, 404)
    .onError(BookingNotFound, 404)
    .onError(NotYours, 403)
    .onError(RoomTaken, 409)
    .get("/", { query: Period, docs: { summary: "List the bookings of a room" } }, async (c, { query }) => {
      const { roomId, from, to } = query;
      const found = await bookings.list(roomId, new Date(from), new Date(to));
      // Everyone sees when the room is taken, but not by whom.
      return c.json(found.map(({ id, title, startsAt, endsAt }) => ({ id, title, startsAt, endsAt })));
    })
    .post("/", { json: NewBooking, docs: { summary: "Book a room" } }, async (c, { json }) => {
      const { roomId, title, startsAt, endsAt } = json;
      const wanted = { roomId, title, startsAt: new Date(startsAt), endsAt: new Date(endsAt) };
      return c.json(await bookings.book(wanted, c.get("user")), 201);
    })
    .delete("/:id", { docs: { summary: "Cancel a booking of your own" } }, async (c) => {
      await bookings.cancel(c.req.param("id"), c.get("user"));
      return c.body(null, 204);
    });
