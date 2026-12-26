import { checkLimit, defaultRateLimits } from "../middleware/rate-limit.ts";
import { networkOf } from "../network.ts";
import type { RateLimitStore } from "../rate-limit-store.ts";

interface Limit {
  readonly count: number;
  readonly minutes: number;
}

/**
 * How often a password may be tried. Someone who guesses can use up the limit of an account, but only from many
 * places, and its owner can still get in by choosing a new password.
 */
const LOGIN = {
  byClientAndEmail: { count: 10, minutes: 15 },
  byClient: { count: 100, minutes: 60 },
  byEmail: { count: 100, minutes: 60 },
} satisfies Record<string, Limit>;

/** How many emails someone can have sent. */
const EMAIL = {
  byClient: { count: 20, minutes: 60 },
  byEmail: { count: 5, minutes: 60 },
} satisfies Record<string, Limit>;

/** Refuses those who try too much. It counts for addresses without an account too, and so doesn't give them away. */
export class Attempts {
  readonly #store: RateLimitStore | undefined;

  constructor(store: RateLimitStore | undefined) {
    this.#store = store;
  }

  async checkLogin(ip: string | undefined, email: string): Promise<void> {
    const client = ip && networkOf(ip);
    // From the narrowest on, so that whoever is refused here doesn't use up the limits of others.
    await this.#check("login", `${client} ${email}`, LOGIN.byClientAndEmail);
    if (client) await this.#check("login-client", client, LOGIN.byClient);
    await this.#check("login-email", email, LOGIN.byEmail);
  }

  async checkEmail(ip: string | undefined, email: string): Promise<void> {
    if (ip) await this.#check("email-client", networkOf(ip), EMAIL.byClient);
    await this.#check("email", email, EMAIL.byEmail);
  }

  async #check(name: string, key: string, { count, minutes }: Limit): Promise<void> {
    const store = this.#store ?? defaultRateLimits();
    checkLimit(await store.hit(`moradon/accounts/${name}`, key, minutes * 60_000), count);
  }
}
