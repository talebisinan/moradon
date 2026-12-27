/** Tells another service about a change, with a signature that it can check. */
import { createHmac } from "node:crypto";
import { GiveUpError, type Jobs } from "moradon";
import type { Check } from "./monitor.ts";

export interface Webhook {
  readonly url: string;
  /** Known to both sides. */
  readonly secret: string;
}

/** The receiver computes the same from the body as it arrived, and compares. */
export const signatureOf = (body: string, secret: string) =>
  createHmac("sha256", secret).update(body).digest("hex");

export const alertJob = (jobs: Jobs, { url, secret }: Webhook) =>
  jobs.define("alert", async (check: Check, { id, signal }) => {
    const body = JSON.stringify({ id, ...check });
    const reply = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", "x-signature": signatureOf(body, secret) },
      body,
      signal,
    });
    if (reply.ok) return;
    const problem = `the webhook answered ${reply.status}`;
    // It refuses this message, and will do so next time. Any other error may pass, so the job is tried again.
    if (reply.status === 400 || reply.status === 401) throw new GiveUpError(problem);
    throw new Error(problem);
  });
