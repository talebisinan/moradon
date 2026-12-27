import { App } from "../app.ts";
import type { Context } from "../context.ts";
import { HttpError } from "../errors.ts";
import type { Middleware } from "../middleware.ts";
import type { AccountService, NewLogin, Visitor } from "./account-service.ts";
import type { Login, User } from "./account-store.ts";
import {
  BOTH_PASSWORDS,
  DEVICES,
  EMAIL_AND_PASSWORD,
  EMAIL_ONLY,
  TOKEN_AND_NEW_PASSWORD,
  TOKEN_ONLY,
  USER,
} from "./inputs.ts";

type AnyContext = Context<any, any, any>;

export const visitorOf = ({ req }: AnyContext): Visitor => ({
  ip: req.ip,
  userAgent: req.header("user-agent"),
});

/** What the routes need to know of cookies. */
export interface Logins {
  readonly required: Middleware<{ user: User }>;
  /** Only after `required`. */
  readonly loginOf: (c: AnyContext) => Promise<Login>;
  readonly start: (c: AnyContext, login: NewLogin) => Promise<void>;
  readonly end: (c: AnyContext) => Promise<void>;
}

export type AccountRoutes = ReturnType<typeof createRoutes>;

const SENT = "An email is on its way, if the address is right";
const LINK_ENDED = "The link was used already, or is too old";
const BAD_PASSWORD = "The new password can't be used";
const WRONG_PASSWORD = "The password is wrong";

export function createRoutes(service: AccountService, logins: Logins) {
  const forEveryone = new App()
    .use(neverKeep)
    .use(answerOnceTold(service))
    .post(
      "/sign-up",
      {
        json: EMAIL_ONLY,
        docs: { summary: "Send a link to choose the first password", replies: { 202: SENT } },
      },
      async (c) => {
        await service.signUp(c.req.valid("json").email, visitorOf(c));
        return c.body(null, 202);
      },
    )
    .post(
      "/forgot-password",
      {
        json: EMAIL_ONLY,
        docs: { summary: "Send a link to choose another password", replies: { 202: SENT } },
      },
      async (c) => {
        await service.forgotPassword(c.req.valid("json").email, visitorOf(c));
        return c.body(null, 202);
      },
    )
    .post(
      "/set-password",
      {
        json: TOKEN_AND_NEW_PASSWORD,
        docs: {
          summary: "Choose a password with a link, and log in",
          replies: { 200: USER, 410: LINK_ENDED, 422: BAD_PASSWORD },
        },
      },
      async (c) => {
        const { token, newPassword } = c.req.valid("json");
        const login = await service.setPassword(token, newPassword, visitorOf(c));
        await logins.start(c, login);
        return c.json(login.user);
      },
    )
    .post(
      "/confirm-email",
      {
        json: TOKEN_ONLY,
        docs: {
          summary: "Confirm a new email address with a link",
          replies: { 204: "Done", 410: LINK_ENDED },
        },
      },
      async (c) => {
        await service.confirmEmail(c.req.valid("json").token);
        return c.body(null, 204);
      },
    )
    .post(
      "/login",
      {
        json: EMAIL_AND_PASSWORD,
        docs: {
          summary: "Log in",
          replies: { 200: USER, 401: "The email address or the password is wrong" },
        },
      },
      async (c) => {
        const { email, password } = c.req.valid("json");
        const login = await service.logIn(email, password, visitorOf(c));
        await logins.start(c, login);
        return c.json(login.user);
      },
    )
    .post("/logout", { docs: { summary: "Log out", replies: { 204: "Done" } } }, async (c) => {
      await logins.end(c);
      return c.body(null, 204);
    });

  return forEveryone
    .use(logins.required)
    .get("/", { docs: { summary: "Get who is logged in", replies: { 200: USER, 401: "Nobody is" } } }, (c) =>
      c.json(c.get("user")),
    )
    .post(
      "/password",
      {
        json: BOTH_PASSWORDS,
        docs: {
          summary: "Change the password, and sign out the other devices",
          replies: { 204: "Done", 403: WRONG_PASSWORD, 422: BAD_PASSWORD },
        },
      },
      async (c) => {
        const { password, newPassword } = c.req.valid("json");
        await service.changePassword(await logins.loginOf(c), password, newPassword, visitorOf(c));
        return c.body(null, 204);
      },
    )
    .post(
      "/email",
      {
        json: EMAIL_AND_PASSWORD,
        docs: {
          summary: "Send a link to another email address",
          replies: { 202: SENT, 403: WRONG_PASSWORD },
        },
      },
      async (c) => {
        const { email, password } = c.req.valid("json");
        await service.changeEmail(await logins.loginOf(c), password, email, visitorOf(c));
        return c.body(null, 202);
      },
    )
    .get(
      "/devices",
      { docs: { summary: "List where the user is logged in", replies: { 200: DEVICES } } },
      async (c) => c.json(await service.devicesOf(await logins.loginOf(c))),
    )
    .delete(
      "/devices/:id",
      { docs: { summary: "Sign out a device", replies: { 204: "Done", 404: "There is no such device" } } },
      async (c) => {
        const wasThere = await service.store.endSession(c.get("user").id, c.req.param("id"));
        if (!wasThere) throw new HttpError(404, "there is no such device");
        return c.body(null, 204);
      },
    )
    .post(
      "/sign-out-others",
      { docs: { summary: "Sign out all other devices", replies: { 204: "Done" } } },
      async (c) => {
        const { user, sessionId } = await logins.loginOf(c);
        await service.store.endSessions(user.id, sessionId);
        return c.body(null, 204);
      },
    );
}

/** Answers a change such as a logout once it counts in the other processes too, which may remember logins. */
const answerOnceTold =
  (service: AccountService): Middleware =>
  async (c, next) => {
    const reply = await next();
    if (c.req.method !== "GET") await service.told();
    return reply;
  };

/** Has neither browsers nor proxies keep replies about accounts. */
const neverKeep: Middleware = (c, next) => {
  c.header("cache-control", "no-store");
  return next();
};
