import type { Mail, Mailer } from "../mail/mailer.ts";

/** Keeps emails instead of sending them. */
export class Outbox implements Mailer {
  readonly mails: Mail[] = [];

  async send(mail: Mail): Promise<void> {
    this.mails.push(mail);
  }

  /** The last email to an address. It throws an error if there is none. */
  lastTo(address: string): Mail {
    const mail = this.mails.findLast(({ to }) => to === address);
    if (mail) return mail;
    const others = this.mails.map(({ to, subject }) => `\n  ${to}: ${subject}`).join("");
    throw new Error(`there is no email to ${address}${others && `, only${others}`}`);
  }

  /** The first link in the last email to an address. */
  linkTo(address: string): URL {
    const { text, subject } = this.lastTo(address);
    const link = /https?:\/\/[^\s<>"]+/.exec(text)?.[0];
    if (link === undefined) throw new Error(`there is no link in "${subject}"`);
    return new URL(link);
  }
}
