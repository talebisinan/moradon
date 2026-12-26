/** Logging in takes only a name. For passwords and emails, see `Accounts`. */
import { App, HttpError, type Middleware, type Session } from "moradon";
import { z } from "zod";

export interface Visitor {
  readonly name: string;
}

const Login = z.object({ name: z.string().trim().min(1).max(30) });

export const loginRoutes = new App<{ session: Session<Visitor> }>()
  .get("/me", (c) => c.json(c.get("session").data ?? null))
  .post("/login", { json: Login }, (c) => {
    c.get("session").start(c.req.valid("json"));
    return c.body(null, 204);
  })
  .post("/logout", (c) => {
    c.get("session").end();
    return c.body(null, 204);
  });

/** Lets only those pass who are logged in, and gives the routes after it their `name`. */
export const requireLogin: Middleware<{ session: Session<Visitor>; name: string }> = (c, next) => {
  const visitor = c.get("session").data;
  if (!visitor) throw new HttpError(401, "log in first");
  c.set("name", visitor.name);
  return next();
};
