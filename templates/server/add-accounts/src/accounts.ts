/** What accounts need: a server for email, and jobs that send the emails. */
import { Accounts, createMailer, type Database, Jobs, type Mailer, settings } from "moradon";
import { z } from "zod";

export interface AccountParts {
  readonly mailer: Mailer;
  /** Such as `https://example.com`. Links in emails start with it. */
  readonly origin: string;
}

/** Reads the settings. Tests can pass parts of their own instead, such as an `Outbox` for the emails. */
export function accountParts(): AccountParts {
  const { ORIGIN, SMTP_URL, MAIL_FROM } = settings({
    ORIGIN: z.url().default("http://localhost:3000"),
    /** While you develop you don't need one, and emails are printed. */
    SMTP_URL: z.string().optional(),
    MAIL_FROM: z.string().default("my-app <my-app@localhost>"),
  });
  return { mailer: createMailer({ url: SMTP_URL, from: MAIL_FROM }), origin: ORIGIN };
}

export function createAccounts(database: Database, { mailer, origin }: AccountParts) {
  const jobs = new Jobs({ database });
  return { jobs, accounts: new Accounts({ database, jobs, mailer, origin, appName: "my-app" }) };
}
