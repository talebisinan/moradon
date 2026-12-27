# Email

Send emails over SMTP. This needs the package `nodemailer`:

```sh
bun add nodemailer
```

```ts
import { createMailer } from "moradon";

const mailer = createMailer({
  url: process.env.SMTP_URL, // smtps://user:password@smtp.example.com
  from: "My App <hello@example.com>",
});

await mailer.send({
  to: "ada@example.com",
  subject: "Your order",
  text: "Thank you for your order!",
  html: "<p>Thank you for your order!</p>", // optional
});
```

## During development

Without a `url`, emails are printed to the terminal when you run the app with `moradon dev`. The same happens in `bun test`. Anywhere else, a missing `url` throws an error at startup, so that you notice it before a user waits for an email.

## Send emails in the background

Mail servers can be slow or unavailable. Send emails from a [job](jobs.md), so that the request doesn't wait and failed emails are retried:

```ts
const sendEmail = jobs.define("send-email", (mail: Mail) => mailer.send(mail));

app.post("/orders", { json: NewOrder }, async (c, { json }) => {
  const order = await orders.add(json);
  await sendEmail.add({ to: order.email, subject: "Your order", text: receipt(order) });
  return c.json(order, 201);
});
```

If the mail server says that the address doesn't exist, `mailer.send` throws a [`GiveUpError`](jobs.md#retries). The job then isn't retried, because that wouldn't help.

## Use an email API

A mailer is any object with a `send` method, so you can use a provider's HTTP API:

```ts
import { fetch, type Mailer } from "moradon";

const mailer: Mailer = {
  async send({ to, subject, text }) {
    const response = await fetch("https://api.mail.example/send", {
      method: "POST",
      headers: { authorization: `Bearer ${API_KEY}`, "content-type": "application/json" },
      body: JSON.stringify({ to, subject, text }),
    });
    if (!response.ok) throw new Error(`the email failed with ${response.status}`);
  },
};
```

## Test emails

Pass an `Outbox`, which keeps emails in a list. See [Testing](testing.md#test-emails).
