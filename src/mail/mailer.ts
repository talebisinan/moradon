import { isDeveloping } from "../developing.ts";
import { GiveUpError } from "../jobs/give-up-error.ts";
import { log } from "../log.ts";

export interface Mail {
  readonly to: string;
  readonly subject: string;
  readonly text: string;
  readonly html?: string;
}

/** Sends email, however it does that. */
export interface Mailer {
  /** Resolves once the server for email has taken it. */
  send(mail: Mail): Promise<void>;
}

/**
 * Makes a mailer for a URL such as `smtps://user:password@smtp.example.com`. While you develop there needn't be
 * one, and then it prints emails instead.
 */
export function createMailer(options: { readonly url: string | undefined; readonly from: string }): Mailer {
  const { url, from } = options;
  if (url !== undefined) return new SmtpMailer(url, from);
  if (isDeveloping() || process.env.NODE_ENV === "test") return new ConsoleMailer();
  throw new TypeError("outside of development, a mailer needs the URL of a server");
}

/** Prints emails instead of sending them. */
class ConsoleMailer implements Mailer {
  async send({ to, subject, text }: Mail): Promise<void> {
    log.info(`email to ${to}: ${subject}\n\n${text.replace(/^/gm, "    ")}\n`);
  }
}

/** The part of nodemailer that is used here. */
interface Transport {
  sendMail(mail: Mail & { readonly from: string }): Promise<unknown>;
}

const TIMEOUT_MS = 20_000;

/** Sends emails by SMTP, with the package `nodemailer`. */
export class SmtpMailer implements Mailer {
  readonly #url: string;
  readonly #from: string;
  #transport: Promise<Transport> | undefined;

  constructor(url: string, from: string) {
    if (!/^smtps?:\/\//.test(url)) {
      throw new TypeError("the URL of a server for email starts with smtp:// or smtps://");
    }
    this.#url = url;
    this.#from = from;
  }

  async send(mail: Mail): Promise<void> {
    this.#transport ??= this.#connect().catch((error) => {
      this.#transport = undefined;
      throw error;
    });
    const transport = await this.#transport;
    try {
      await transport.sendMail({ from: this.#from, ...mail });
    } catch (error) {
      if (isRefused(error))
        throw new GiveUpError("the server refuses this address or email", { cause: error });
      throw error;
    }
  }

  async #connect(): Promise<Transport> {
    // Named so that TypeScript doesn't miss the package in apps that send no email.
    const name = "nodemailer";
    const { createTransport } = await import(name).catch((cause) => {
      throw new Error("to send email, add the package: bun add nodemailer", { cause });
    });
    return createTransport(optionsOf(new URL(this.#url)));
  }
}

/** Whether the server will never take this email. Trying again may help with anything else, such as a login. */
function isRefused(error: unknown): boolean {
  const { responseCode, command } = error as { responseCode?: number; command?: string };
  return (responseCode ?? 0) >= 500 && (command === "RCPT TO" || command === "DATA");
}

function optionsOf({ protocol, hostname, port, username, password }: URL) {
  const isEncrypted = protocol === "smtps:";
  return {
    host: hostname.replace(/^\[|\]$/g, ""),
    port: Number(port) || (isEncrypted ? 465 : 587),
    secure: isEncrypted,
    // Otherwise someone in between could have the password sent as plain text.
    requireTLS: !isEncrypted && username !== "",
    ...(username && { auth: { user: decodeURIComponent(username), pass: decodeURIComponent(password) } }),
    connectionTimeout: TIMEOUT_MS,
    greetingTimeout: TIMEOUT_MS,
    socketTimeout: TIMEOUT_MS,
  };
}
