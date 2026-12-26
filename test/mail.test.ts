import { expect, spyOn, test } from "bun:test";
import { createMailer } from "../src/index.ts";

/** A server that takes any email, and gives what it was told. */
function smtpServer() {
  const lines: string[] = [];
  let isData = false;
  const server = Bun.listen({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      open: (socket) => void socket.write("220 test\r\n"),
      data(socket, bytes) {
        for (const line of bytes.toString().split("\r\n").slice(0, -1)) {
          lines.push(line);
          if (isData && line !== ".") continue;
          isData = line === "DATA";
          if (line === "STARTTLS") socket.write("502 not here\r\n");
          else socket.write(isData ? "354 go on\r\n" : "250 fine\r\n");
        }
      },
    },
  });
  return { lines, port: server.port, [Symbol.dispose]: () => server.stop(true) };
}

const mail = { to: "ada@example.com", subject: "Grüße\r\nBcc: eve@example.com", text: "Hello Ada" };

test("a mailer sends by SMTP, and nobody else gets the email", async () => {
  using server = smtpServer();
  const mailer = createMailer({ url: `smtp://127.0.0.1:${server.port}`, from: "Notes <notes@example.com>" });
  await mailer.send(mail);
  expect(server.lines).toContain("MAIL FROM:<notes@example.com>");
  expect(server.lines.filter((line) => line.startsWith("RCPT"))).toEqual(["RCPT TO:<ada@example.com>"]);
  expect(server.lines).toContain("Hello Ada");
  expect(server.lines.some((line) => /^bcc:/i.test(line))).toBe(false);
});

test("a password is never sent without encryption", async () => {
  using server = smtpServer();
  const mailer = createMailer({ url: `smtp://ada:s%40cret@127.0.0.1:${server.port}`, from: "a@example.com" });
  await expect(mailer.send(mail)).rejects.toThrow();
  expect(server.lines.join()).not.toContain("AUTH");
});

test("an email that can't be sent is an error", async () => {
  // Nothing listens there.
  const mailer = createMailer({ url: `smtp://127.0.0.1:1`, from: "a@example.com" });
  await expect(mailer.send(mail)).rejects.toThrow();
});

test("without a server, emails are printed, but not in production", async () => {
  const { NODE_ENV, LOG_LEVEL } = process.env;
  const lines: string[] = [];
  using _ = spyOn(console, "log").mockImplementation((line) => void lines.push(line));
  process.env.LOG_LEVEL = "info";
  await createMailer({ url: undefined, from: "a@example.com" }).send(mail);
  if (LOG_LEVEL === undefined) delete process.env.LOG_LEVEL;
  else process.env.LOG_LEVEL = LOG_LEVEL;
  await Bun.sleep(30);
  expect(lines.join("\n")).toContain("Hello Ada");
  process.env.NODE_ENV = "production";
  try {
    expect(() => createMailer({ url: undefined, from: "a@example.com" })).toThrow(
      "needs the URL of a server",
    );
  } finally {
    process.env.NODE_ENV = NODE_ENV;
  }
  expect(() => createMailer({ url: "https://example.com", from: "a@example.com" })).toThrow("smtp://");
});
