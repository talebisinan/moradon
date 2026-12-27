import { Accounts, App, createMailer, Database } from "moradon";

const database = new Database("sqlite://data/app.db");
const mailer = createMailer({ url: process.env.SMTP_URL, from: "hello@example.com" });
const accounts = new Accounts({ database, mailer, origin: "https://example.com" });

export default new App()
  .with(database)
  .route("/api/account", accounts.routes) // sign-up, login, password reset
  .use(accounts.required) // routes below need a login
  .get("/api/me", (c) => c.json(c.get("user")));
