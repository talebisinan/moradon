import type { Bus } from "../bus.ts";
import type { Context } from "../context.ts";
import type { Database } from "../database/database.ts";
import { HttpError } from "../errors.ts";
import type { Jobs } from "../jobs/jobs.ts";
import type { Mailer } from "../mail/mailer.ts";
import type { MaybePromise } from "../maybe-promise.ts";
import type { Middleware } from "../middleware.ts";
import { type RateLimitStore, SqlRateLimits } from "../rate-limit-store.ts";
import type { Reply } from "../reply.ts";
import type { Resource } from "../resource.ts";
import { AccountService, type NewLogin, SESSION_MS } from "./account-service.ts";
import type { ListedUser, Login, User } from "./account-store.ts";
import { type AccountEmails, createEmails } from "./emails.ts";
import { LiveConnections } from "./live-connections.ts";
import { type AccountRoutes, createRoutes, visitorOf } from "./routes.ts";

export interface AccountsOptions {
  /** Where to keep the accounts, in tables that start with `moradon_account`. */
  readonly database: Database;
  readonly mailer: Mailer;
  /** Has emails go out as jobs, so that one that fails is sent again. Without this it is only logged. */
  readonly jobs?: Jobs;
  /** Where people open the app, such as `https://example.com`. Links in emails start with it. */
  readonly origin: string;
  /** What emails call the app. By default it is the host of `origin`. */
  readonly appName?: string;
  /**
   * The paths of the pages that links in emails open, `/set-password` and `/confirm-email` by default. The page
   * finds the token after the `#`, where neither logs nor other sites see it, and sends it to the route.
   */
  readonly pages?: { readonly setPassword?: string; readonly confirmEmail?: string };
  /** 15 by default, which NIST asks for where a password is all that someone needs. */
  readonly minPasswordLength?: number;
  /** Says what is wrong with a new password, or nothing, such as after looking in a list of leaked ones. */
  readonly checkPassword?: (password: string, email: string) => MaybePromise<string | undefined>;
  /** Replaces some of the emails, such as to translate them. */
  readonly emails?: Partial<AccountEmails>;
  /** Runs for each new account, in the same transaction. If it fails, there is no account. */
  readonly onSignUp?: (user: User) => MaybePromise<void>;
  /** Where to count attempts. By default that is the database if it is PostgreSQL, and otherwise all processes of one `serve` count together. */
  readonly rateLimits?: RateLimitStore;
  /**
   * For how many seconds each process may remember who a cookie belongs to instead of asking the database again, 0 by
   * default. The other processes hear of a logout or a new password a moment later, so a request right after may
   * still get through. If that message is lost, it takes this long.
   */
  readonly cacheSeconds?: number;
  /**
   * Tells processes on other machines of logouts, by default the one of `app.with(bus)`. Without any, they only
   * notice after `cacheSeconds`.
   */
  readonly bus?: Bus;
}

type AnyContext = Context<any, any, any>;

/**
 * Accounts with an email address and a password. Mount `accounts.routes` and use `accounts.required` before the
 * routes that need a login: `c.get("user")` then is who sent the request.
 */
export class Accounts implements Resource {
  readonly uses: readonly Resource[];
  /**
   * Has `c.get("user")` say who sent the request, and refuses it with a 401 if nobody is logged in. Sockets and
   * events that start after this end when the login does.
   */
  readonly required: Middleware<{ user: User }>;
  /** Has `c.get("user")` say who sent the request, or be nothing. */
  readonly optional: Middleware<{ user: User | undefined }>;
  /** What the pages for accounts need. Mount it at a path such as `/api/account`. */
  readonly routes: AccountRoutes;
  readonly #service: AccountService;
  readonly #live: LiveConnections;
  readonly #cookie: { readonly name: string; readonly secure: boolean };
  /** What was found for each request, so that it's looked up only once. */
  readonly #logins = new WeakMap<AnyContext, Promise<Login | undefined>>();

  constructor(options: AccountsOptions) {
    const { origin, hostname, protocol } = new URL(options.origin);
    if (origin === "null") throw new TypeError("the origin is like https://example.com");
    const { appName = hostname, pages = {} } = options;
    const paths = {
      "set-password": pages.setPassword ?? "/set-password",
      "change-email": pages.confirmEmail ?? "/confirm-email",
    };
    this.uses = [options.database];
    this.#service = new AccountService({
      database: options.database,
      mailer: options.mailer,
      jobs: options.jobs,
      emails: { ...createEmails(appName), ...options.emails },
      rateLimits:
        options.rateLimits ??
        (options.database.adapter === "postgres" ? new SqlRateLimits(options.database) : undefined),
      minPasswordLength: options.minPasswordLength ?? 15,
      checkPassword: options.checkPassword ?? (() => undefined),
      onSignUp: options.onSignUp ?? (() => {}),
      cacheSeconds: options.cacheSeconds ?? 0,
      bus: options.bus,
      linkTo: (kind, secret) => `${origin}${paths[kind]}#${secret}`,
    });
    this.#live = new LiveConnections((ids) => this.#service.store.liveSessions(ids, Date.now()));
    const secure = protocol === "https:";
    // Browsers only take a cookie with this prefix from the site itself, not from its subdomains.
    this.#cookie = { name: secure ? "__Host-login" : "login", secure };
    this.optional = (c, next) => this.#identify(c, next, false);
    this.required = (c, next) => this.#identify(c, next, true);
    this.routes = createRoutes(this.#service, {
      required: this.required,
      loginOf: async (c) => (await this.#loginOf(c))!,
      start: (c, login) => this.#start(c, login),
      end: (c) => this.#end(c),
    }).with(this);
  }

  /** Makes an account without an email, such as for a test or the first admin. It gives nothing if there is one. */
  create(email: string, password: string): Promise<User | undefined> {
    return this.#service.create(email, password);
  }

  async find(by: { readonly id: string } | { readonly email: string }): Promise<User | undefined> {
    const account = await this.#service.store.find(
      "email" in by ? { email: by.email.trim().toLowerCase() } : by,
    );
    return account && { id: account.id, email: account.email, createdAt: account.createdAt };
  }

  /** Every account, the oldest first, with how many places it is logged in at. For a page where an admin sees them. */
  list(): Promise<ListedUser[]> {
    return this.#service.store.all(Date.now());
  }

  /**
   * Gives an account another password without asking for the old one, as an admin does for someone who is locked
   * out. The account stays the same one, all its logins end, and its owner gets the email that says so. It gives
   * false when there is no such account, and throws a 422 for a password that isn't allowed.
   */
  async setPassword(id: string, password: string): Promise<boolean> {
    const isThere = await this.#service.givePassword(id, password);
    await this.#service.told();
    return isThere;
  }

  /**
   * Deletes an account with its logins. Tables of the app's own can refer to `moradon_accounts (id)` with
   * `ON DELETE CASCADE` to go with it.
   */
  async delete(id: string): Promise<void> {
    await this.#service.store.delete(id);
    await this.#service.told();
  }

  /** Has a user who is logged in type the password again, before something that can't be undone. */
  async checkPassword(c: Context<{ user: User }, any, any>, password: string): Promise<void> {
    await this.#service.checkPassword(c.get("user"), password, visitorOf(c));
  }

  /** Waits until all emails are sent. */
  async stop(): Promise<void> {
    this.#live.stop();
    await this.#service.settle();
  }

  async #identify(c: AnyContext, next: () => MaybePromise<Reply>, isRequired: boolean): Promise<Reply> {
    const login = await this.#loginOf(c);
    if (!login && isRequired) throw new HttpError(401, "log in first");
    c.set("user", login?.user);
    const reply = await next();
    if (login) this.#live.watch(reply, login.sessionId);
    return reply;
  }

  #loginOf(c: AnyContext): Promise<Login | undefined> {
    let found = this.#logins.get(c);
    if (!found) {
      found = this.#findLogin(c);
      this.#logins.set(c, found);
    }
    return found;
  }

  async #findLogin(c: AnyContext): Promise<Login | undefined> {
    const secret = c.req.cookie(this.#cookie.name);
    const login = await this.#service.findLogin(secret, visitorOf(c));
    if (login?.wasRenewed) this.#setCookie(c, secret!);
    return login;
  }

  /** Logs the visitor in, in place of whoever was before. */
  async #start(c: AnyContext, { secret }: NewLogin): Promise<void> {
    await this.#service.logOut(c.req.cookie(this.#cookie.name));
    this.#setCookie(c, secret);
  }

  async #end(c: AnyContext): Promise<void> {
    await this.#service.logOut(c.req.cookie(this.#cookie.name));
    c.deleteCookie(this.#cookie.name, { secure: this.#cookie.secure });
  }

  #setCookie(c: AnyContext, secret: string): void {
    c.setCookie(this.#cookie.name, secret, { secure: this.#cookie.secure, maxAge: SESSION_MS / 1000 });
  }
}
