import type { Bus } from "../bus.ts";
import { Channel } from "../channel.ts";
import { CleanUpSchedule } from "../clean-up-schedule.ts";
import type { Database } from "../database/database.ts";
import { isDuplicate } from "../database/database.ts";
import { HttpError } from "../errors.ts";
import type { Job, Jobs } from "../jobs/jobs.ts";
import { log } from "../log.ts";
import type { Mailer } from "../mail/mailer.ts";
import type { MaybePromise } from "../maybe-promise.ts";
import type { RateLimitStore } from "../rate-limit-store.ts";
import { createSecret, hashSecret, isSecret } from "../session-id.ts";
import { ShortCache } from "../short-cache.ts";
import { AccountStore, type Device, type Login, type Permit, type User } from "./account-store.ts";
import { Attempts } from "./attempts.ts";
import { nameDevice } from "./device-name.ts";
import type { AccountEmails } from "./emails.ts";
import { normalizeEmail } from "./inputs.ts";
import { hashPassword, isPassword } from "./passwords.ts";

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

/** How long a login lasts that nobody uses. */
export const SESSION_MS = 30 * DAY_MS;

/** How often the time of the last use is written down, which would otherwise be a write for each request. */
const TOUCH_MS = 5 * MINUTE_MS;

const CLEAN_UP_MS = 10 * MINUTE_MS;

/** What sent a request. */
export interface Visitor {
  readonly ip: string | undefined;
  readonly userAgent: string | undefined;
}

/** A login that was just made. Only the visitor's cookie has the secret. */
export interface NewLogin {
  readonly user: User;
  readonly secret: string;
}

export interface AccountServiceOptions {
  readonly database: Database;
  readonly mailer: Mailer;
  readonly jobs: Jobs | undefined;
  readonly emails: AccountEmails;
  readonly rateLimits: RateLimitStore | undefined;
  readonly minPasswordLength: number;
  readonly checkPassword: (password: string, email: string) => MaybePromise<string | undefined>;
  readonly onSignUp: (user: User) => MaybePromise<void>;
  readonly cacheSeconds: number;
  readonly bus: Bus | undefined;
  /** Makes the address of the page that a link in an email opens. */
  readonly linkTo: (kind: Permit["kind"], secret: string) => string;
}

/**
 * An email to send. As a job it stays in the database until then, so it has no link, which would let whoever
 * reads the database in.
 */
type Message =
  /** `mayBeNew` has someone without an account get one. */
  | { readonly kind: "choose-password"; readonly email: string; readonly mayBeNew: boolean }
  | { readonly kind: "confirm-email"; readonly email: string; readonly accountId: string }
  | { readonly kind: "password-changed"; readonly email: string }
  | { readonly kind: "email-changed"; readonly email: string; readonly newEmail: string };

/** What people can do with their accounts. It knows no cookies or routes. */
export class AccountService {
  readonly store: AccountStore;
  readonly #options: AccountServiceOptions;
  readonly #attempts: Attempts;
  readonly #underWay = new Set<Promise<void>>();
  readonly #messages: Job<Message> | undefined;
  readonly #cleanUps = new CleanUpSchedule(CLEAN_UP_MS);
  /** Logins by the hash of their secret. */
  readonly #logins: ShortCache<Login>;
  /** Says whose logins have changed. */
  readonly #changes: Channel<string> | undefined;

  constructor(options: AccountServiceOptions) {
    this.#options = options;
    this.#logins = new ShortCache(options.cacheSeconds);
    if (this.#logins.isOn) {
      this.#changes = new Channel("moradon/accounts", options.bus ? { bus: options.bus } : {});
      this.#changes.subscribe("changed", (id) => this.#logins.deleteWhere(({ user }) => user.id === id), {
        onMissed: () => this.#logins.clear(),
      });
    }
    this.store = new AccountStore(options.database, (id) => this.#changes?.publish("changed", id));
    this.#attempts = new Attempts(options.rateLimits);
    this.#messages = options.jobs?.define("moradon/accounts/email", (message: Message) =>
      this.#deliver(message),
    );
  }

  /** Resolves once the other processes of the same `serve` have forgotten the logins that have changed. */
  async told(): Promise<void> {
    await this.#changes?.["~settled"]();
  }

  /** Resolves once all emails are on their way. */
  async settle(): Promise<void> {
    while (this.#underWay.size > 0) await Promise.all(this.#underWay);
  }

  /** Makes an account for an address that is known to be right, and gives nothing if it has one already. */
  async create(email: string, password: string): Promise<User | undefined> {
    const hash = await hashPassword(password);
    try {
      return await this.#options.database.transaction(() => this.#add(normalizeEmail(email), hash));
    } catch (error) {
      if (isDuplicate(error) && (await this.store.find({ email: normalizeEmail(email) }))) return undefined;
      throw error;
    }
  }

  /** Sends a link to choose a password. The answer is the same for those who have an account already. */
  async signUp(typedEmail: string, { ip }: Visitor): Promise<void> {
    const email = normalizeEmail(typedEmail);
    await this.#attempts.checkEmail(ip, email);
    await this.#send({ kind: "choose-password", email, mayBeNew: true });
  }

  /** Sends a link to choose another password, if there is such an account. The answer doesn't say so. */
  async forgotPassword(typedEmail: string, { ip }: Visitor): Promise<void> {
    const email = normalizeEmail(typedEmail);
    await this.#attempts.checkEmail(ip, email);
    await this.#send({ kind: "choose-password", email, mayBeNew: false });
  }

  /** Sets the password of a new account or of an old one, whose other logins and links then end. */
  async setPassword(token: string, password: string, visitor: Visitor): Promise<NewLogin> {
    const id = hashSecret(token);
    const permit = await this.store.findLink(id, "set-password");
    if (!permit) throw new LinkExpiredError();
    await this.#checkNewPassword(password, permit.email);
    const hash = await hashPassword(password);
    const setIt = async () => {
      await this.store.lockLinks(permit);
      if (!(await this.store.takeLink(id))) throw new LinkExpiredError();
      const { email, accountId } = permit;
      const account = await this.store.find(accountId === null ? { email } : { id: accountId });
      const user = account ?? (await this.#add(email, hash));
      if (account) {
        await this.store.setPassword(account.id, hash);
        await this.store.endSessions(account.id);
      }
      await this.store.endLinks(user.email, user.id);
      if (account) await this.#send({ kind: "password-changed", email: user.email });
      return this.#startSession(user, visitor);
    };
    return this.#options.database.transaction(setIt).catch(async (error) => {
      // Two links to sign up were opened at the same moment.
      if (isDuplicate(error) && (await this.store.find({ email: permit.email })))
        throw new LinkExpiredError();
      throw error;
    });
  }

  async logIn(typedEmail: string, password: string, visitor: Visitor): Promise<NewLogin> {
    const email = normalizeEmail(typedEmail);
    const account = await this.#authenticate(email, password, visitor);
    if (!account) throw new WrongLoginError();
    this.#cleanUp();
    return this.#options.database.transaction(async () => {
      // The password may have been changed since, to keep out just this visitor.
      if (!(await this.store.replacePassword(account.id, account.password, account.password))) {
        throw new WrongLoginError();
      }
      return this.#startSession(account, visitor);
    });
  }

  /** Finds who a cookie belongs to. */
  async findLogin(
    secret: string | undefined,
    { ip }: Visitor,
  ): Promise<(Login & { wasRenewed: boolean }) | undefined> {
    if (!isSecret(secret)) return undefined;
    const now = Date.now();
    const id = hashSecret(secret);
    const find = () => this.store.findLogin(id, now);
    // What a transaction sees may never count for others.
    const isCached = this.#logins.isOn && !this.#options.database.isInTransaction;
    this.#changes?.["~settle"]();
    const login = await (isCached ? this.#logins.get(id, find) : find());
    if (!login || login.expiresAt <= now) return undefined;
    const wasRenewed = now - login.lastSeenAt >= TOUCH_MS;
    if (wasRenewed) {
      await this.store.touchSession(id, ip ?? null, now, now + SESSION_MS);
      this.#logins.delete(id);
    }
    // A copy, since a handler may change its user.
    return { ...login, user: { ...login.user }, wasRenewed };
  }

  async logOut(secret: string | undefined): Promise<void> {
    if (!isSecret(secret)) return;
    const id = hashSecret(secret);
    const login = await this.store.findLogin(id, Date.now());
    if (login) await this.store.endSession(login.user.id, id);
  }

  async devicesOf({ user, sessionId }: Login): Promise<(Device & { isThisOne: boolean })[]> {
    const devices = await this.store.devicesOf(user.id, Date.now());
    return devices.map((device) => ({ ...device, isThisOne: device.id === sessionId }));
  }

  /**
   * Gives an account another password without asking for the old one, as an admin does for someone who is locked
   * out. It ends all its logins and links, and tells its owner. False when there is no such account.
   */
  async givePassword(id: string, chosen: string): Promise<boolean> {
    const account = await this.store.find({ id });
    if (!account) return false;
    await this.#checkNewPassword(chosen, account.email);
    const hash = await hashPassword(chosen);
    await this.#options.database.transaction(async () => {
      await this.store.lockLinks({ email: account.email, accountId: account.id });
      await this.store.setPassword(account.id, hash);
      await this.store.endSessions(account.id);
      await this.store.endLinks(account.email, account.id);
      await this.#send({ kind: "password-changed", email: account.email });
    });
    return true;
  }

  /** Changes the password, and ends all other logins. */
  async changePassword(
    { user, sessionId }: Login,
    old: string,
    chosen: string,
    visitor: Visitor,
  ): Promise<void> {
    const account = await this.checkPassword(user, old, visitor);
    await this.#checkNewPassword(chosen, account.email);
    const hash = await hashPassword(chosen);
    await this.#options.database.transaction(async () => {
      await this.store.lockLinks({ email: account.email, accountId: account.id });
      if (!(await this.store.replacePassword(account.id, account.password, hash)))
        throw new WrongPasswordError();
      await this.store.endSessions(account.id, sessionId);
      await this.store.endLinks(account.email, account.id);
      await this.#send({ kind: "password-changed", email: account.email });
    });
  }

  /** Sends a link to the new address. Until it is opened, nothing changes. */
  async changeEmail({ user }: Login, password: string, typedEmail: string, visitor: Visitor): Promise<void> {
    const email = normalizeEmail(typedEmail);
    const account = await this.checkPassword(user, password, visitor);
    await this.#attempts.checkEmail(visitor.ip, email);
    await this.#send({ kind: "confirm-email", email, accountId: account.id });
  }

  async confirmEmail(token: string): Promise<void> {
    const id = hashSecret(token);
    const permit = await this.store.findLink(id, "change-email");
    if (!permit?.accountId) throw new LinkExpiredError();
    const { accountId, email } = permit;
    try {
      await this.#options.database.transaction(async () => {
        await this.store.lockLinks(permit);
        const account = await this.store.find({ id: accountId });
        if (!account || !(await this.store.takeLink(id))) throw new LinkExpiredError();
        await this.store.setEmail(accountId, email);
        // Among them are those to choose a password that went to the old address.
        await this.store.endLinks(account.email, accountId);
        await this.#send({ kind: "email-changed", email: account.email, newEmail: email });
      });
    } catch (error) {
      // Someone has signed up with the address in the meantime.
      if (isDuplicate(error)) throw new LinkExpiredError();
      throw error;
    }
  }

  /** Makes sure that it's really the user, or throws an error. */
  async checkPassword(user: User, password: string, visitor: Visitor): Promise<User & { password: string }> {
    const account = await this.#authenticate(user.email, password, visitor);
    if (account?.id !== user.id) throw new WrongPasswordError();
    return account;
  }

  async #authenticate(email: string, password: string, { ip }: Visitor) {
    await this.#attempts.checkLogin(ip, email);
    const account = await this.store.find({ email });
    return (await isPassword(password, account?.password)) ? account : undefined;
  }

  async #checkNewPassword(password: string, email: string): Promise<void> {
    const { minPasswordLength, checkPassword } = this.#options;
    if ([...password].length < minPasswordLength) {
      throw new HttpError(422, `the password has to have at least ${minPasswordLength} characters`);
    }
    if (normalizeEmail(password) === email)
      throw new HttpError(422, "the password can't be the email address");
    const problem = await checkPassword(password, email);
    if (problem !== undefined) throw new HttpError(422, problem);
  }

  async #add(email: string, hash: string): Promise<User> {
    const user = { id: crypto.randomUUID(), email, createdAt: Date.now() };
    await this.store.add(user, hash);
    await this.#options.onSignUp(user);
    return user;
  }

  async #startSession(
    { id, email, createdAt }: User,
    { ip = null, userAgent }: { ip?: string | null | undefined; userAgent: string | undefined },
  ): Promise<NewLogin> {
    const secret = createSecret();
    const now = Date.now();
    const device = { name: nameDevice(userAgent), ip, createdAt: now, lastSeenAt: now };
    await this.store.addSession(hashSecret(secret), id, device, now + SESSION_MS);
    return { user: { id, email, createdAt }, secret };
  }

  async #createLink(permit: Permit, lastsMs: number): Promise<string> {
    const secret = createSecret();
    await this.store.addLink(hashSecret(secret), permit, Date.now() + lastsMs);
    return this.#options.linkTo(permit.kind, secret);
  }

  /** Has an email go out once the answer is given, or the transaction kept. */
  async #send(message: Message): Promise<void> {
    if (this.#messages) await this.#messages.add(message);
    // The time that an answer takes would otherwise tell whether there is an account.
    else
      this.#options.database.afterCommit(() =>
        this.#inBackground("an email about an account", () => this.#deliver(message)),
      );
  }

  async #deliver(message: Message): Promise<void> {
    const { emails, mailer } = this.#options;
    const { email } = message;
    switch (message.kind) {
      case "choose-password": {
        const account = await this.store.find({ email });
        if (!account && !message.mayBeNew) return;
        const permit = { kind: "set-password", email, accountId: account?.id ?? null } as const;
        const link = await this.#createLink(permit, account ? 60 * MINUTE_MS : DAY_MS);
        return mailer.send({ to: email, ...(account ? emails.resetPassword(link) : emails.signUp(link)) });
      }
      case "confirm-email": {
        // Whoever asked shouldn't learn that this address has an account.
        if (await this.store.find({ email })) return;
        const permit = { kind: "change-email", email, accountId: message.accountId } as const;
        const link = await this.#createLink(permit, 60 * MINUTE_MS);
        return mailer.send({ to: email, ...emails.confirmEmail(link) });
      }
      case "password-changed":
        return mailer.send({ to: email, ...emails.passwordChanged() });
      case "email-changed":
        return mailer.send({ to: email, ...emails.emailChanged(message.newEmail) });
    }
  }

  #inBackground(what: string, task: () => Promise<void>): void {
    const done: Promise<void> = task()
      .catch((error) => log.error(`${what} failed`, { error }))
      .finally(() => this.#underWay.delete(done));
    this.#underWay.add(done);
  }

  #cleanUp(): void {
    const now = Date.now();
    if (!this.#cleanUps.takeIfDue(now)) return;
    this.#inBackground("deleting old logins", () => this.store.deleteExpired(now));
  }
}

class LinkExpiredError extends HttpError {
  constructor() {
    super(410, "this link was used already, or is too old");
  }
}

/** It doesn't say which of the two is wrong, which would tell who has an account. */
class WrongLoginError extends HttpError {
  constructor() {
    super(401, "the email address or the password is wrong");
  }
}

/** Not a 401, since that says that nobody is logged in. */
class WrongPasswordError extends HttpError {
  constructor() {
    super(403, "the password is wrong");
  }
}
