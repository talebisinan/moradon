import { createHmac, timingSafeEqual } from "node:crypto";
import type { Context } from "./context.ts";

export interface CookieOptions {
  /** For how many seconds to keep it. Without this, it goes when the browser closes. */
  readonly maxAge?: number;
  readonly path?: string;
  readonly domain?: string;
  /** Keeps the cookie from the page's scripts. True by default. */
  readonly httpOnly?: boolean;
  /**
   * Has the browser send the cookie over HTTPS only. True by default. Most browsers make an exception for
   * localhost, but not Safari.
   */
  readonly secure?: boolean;
  /** Whether requests from other sites have it. By default, only links to this one do. */
  readonly sameSite?: "strict" | "lax" | "none";
}

export function serializeCookie(name: string, value: string, options: CookieOptions = {}): string {
  return new Bun.Cookie(name, value, {
    httpOnly: true,
    secure: true,
    sameSite: "lax",
    path: "/",
    ...options,
  }).serialize();
}

/** A cookie that a client can read but not change, since it has a signature. */
export class SignedCookie {
  readonly #name: string;
  readonly #secrets: readonly string[];
  readonly #options: CookieOptions;

  /** The first secret signs. Any others are older ones, whose signatures still count. */
  constructor(name: string, options: CookieOptions & { readonly secret: string | readonly string[] }) {
    const { secret, ...rest } = options;
    this.#name = name;
    this.#secrets = typeof secret === "string" ? [secret] : secret;
    if (this.#secrets.length === 0 || this.#secrets.some((secret) => secret.length < 32)) {
      throw new TypeError("a secret has to have at least 32 characters");
    }
    this.#options = rest;
  }

  set(c: Context<any, any, any>, value: string): void {
    const signature = this.#sign(value, this.#secrets[0]!).toString("base64url");
    c.setCookie(this.#name, `${value}.${signature}`, this.#options);
  }

  /** The value, or nothing if there is none or its signature is wrong. */
  get(c: Context<any, any, any>): string | undefined {
    const cookie = c.req.cookie(this.#name);
    const dot = cookie?.lastIndexOf(".") ?? -1;
    if (cookie === undefined || dot < 0) return undefined;
    const value = cookie.slice(0, dot);
    const signature = Buffer.from(cookie.slice(dot + 1), "base64url");
    const isSigned = this.#secrets.some((secret) => {
      const expected = this.#sign(value, secret);
      return expected.length === signature.length && timingSafeEqual(expected, signature);
    });
    return isSigned ? value : undefined;
  }

  delete(c: Context<any, any, any>): void {
    c.deleteCookie(this.#name, this.#options);
  }

  /** The name is part of it, so that one cookie's value can't be used for another. */
  #sign(value: string, secret: string): Buffer {
    return createHmac("sha256", secret).update(`${this.#name}=${value}`).digest();
  }
}
