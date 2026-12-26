/** Emails a receipt in the background, so that the customer doesn't wait for the mail server. */
import type { Jobs, Mailer } from "moradon";
import type { Order } from "./orders.ts";

export const receiptJob = (jobs: Jobs, mailer: Mailer) =>
  jobs.define("receipt", ({ id, email, total }: Order) =>
    mailer.send({
      to: email,
      subject: "Your order",
      text: `Thank you! Order ${id} comes to €${(total / 100).toFixed(2)}.`,
    }),
  );
