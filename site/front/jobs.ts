import { App, Database, Jobs } from "moradon";

const database = new Database("sqlite://data/app.db");
const jobs = new Jobs({ database });

const sendReceipt = jobs.define("send-receipt", async (order: { id: string }) => {
  console.log(`sending the receipt for ${order.id}`); // retried if it throws
});
jobs.every("cleanup", { cron: "0 3 * * *" }, () => console.log("cleaning up"));

export default new App().with(jobs).post("/orders", async (c) => {
  await sendReceipt.add({ id: crypto.randomUUID() });
  return c.body(null, 202); // doesn't wait for the job
});
