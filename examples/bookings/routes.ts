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
    .onError((error, c) => {
      if (error instanceof RoomNotFound) return c.json({ error: error.message }, 404);
      if (error instanceof BookingNotFound) return c.json({ error: error.message }, 404);
      if (error instanceof NotYours) return c.json({ error: error.message }, 403);
      if (error instanceof RoomTaken) return c.json({ error: error.message }, 409);
    })
    .get("/", { query: Period, docs: { summary: "List the bookings of a room" } }, async (c) => {
      const { roomId, from, to } = c.req.valid("query");
      const found = await bookings.list(roomId, new Date(from), new Date(to));
      // Everyone sees when the room is taken, but not by whom.
      return c.json(found.map(({ id, title, startsAt, endsAt }) => ({ id, title, startsAt, endsAt })));
    })
    .post("/", { json: NewBooking, docs: { summary: "Book a room" } }, async (c) => {
      const { roomId, title, startsAt, endsAt } = c.req.valid("json");
      const wanted = { roomId, title, startsAt: new Date(startsAt), endsAt: new Date(endsAt) };
      return c.json(await bookings.book(wanted, c.get("user")), 201);
    })
    .delete("/:id", { docs: { summary: "Cancel a booking of your own" } }, async (c) => {
      await bookings.cancel(c.req.param("id"), c.get("user"));
      return c.body(null, 204);
    });
