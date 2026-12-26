import type { Addition } from "./addition.ts";
import type { Change } from "./change.ts";
import { addImport, allOf, extendFunction, replaceOnce } from "./edit.ts";
import type { PageKind } from "./pages/page-kind.ts";

/** Links in emails open two paths of the page. */
const OPEN_PAGE_EVERYWHERE: Change = {
  path: "src/create-app.ts",
  edit: (text) =>
    /\.page\(\s*"\/\*"/.test(text) ? text : replaceOnce(/\.page\("\/",/, () => '.page("/*",')(text),
  byHand: `Links in emails open /set-password and /confirm-email, so have the page answer there too:

.page("/*", page)`,
};

const CHANGES: readonly Change[] = [
  {
    path: "src/create-app.ts",
    edit: allOf(
      addImport('import { type AccountParts, accountParts, createAccounts } from "./accounts.ts";'),
      extendFunction(
        "createApp",
        "parts: AccountParts = accountParts()",
        "const { accounts, jobs } = createAccounts(database, parts);",
      ),
      replaceOnce(
        /^([ \t]*)\.with\(database\)(;?)$/m,
        (_, indent, end) =>
          `${indent}.with(database)\n${indent}.with(jobs)\n${indent}.route("/api/account", accounts.routes)${end}`,
      ),
    ),
    byHand: `Make the accounts where the app is put together, and add them after the database:

  import { accountParts, createAccounts } from "./accounts.ts";

  const { accounts, jobs } = createAccounts(database, accountParts());

  new App()
    .with(database)
    .with(jobs)
    .route("/api/account", accounts.routes)`,
  },
  {
    path: "src/main.ts",
    edit: (text) => (text.includes("proxies") ? text : undefined),
    byHand: `Behind a proxy, which HTTPS usually needs, say so. Otherwise all visitors share the limits on logins:

  await serve(new URL("./app.ts", import.meta.url), { proxies: 1 });`,
  },
  {
    path: "compose.yaml",
    edit: (text) =>
      /^\s*environment:/m.test(text)
        ? undefined
        : replaceOnce(/^( +)build: \.$/m, (line, indent) =>
            [
              line,
              `${indent}# These come from .env, or from the shell.`,
              `${indent}environment:`,
              `${indent}  ORIGIN: \${ORIGIN:?such as https://example.com}`,
              `${indent}  SMTP_URL: \${SMTP_URL:?such as smtps://user:password@smtp.example.com}`,
              `${indent}  MAIL_FROM: \${MAIL_FROM:?such as my-app <hello@example.com>}`,
            ].join("\n"),
          )(text),
    byHand: "Give the app ORIGIN, SMTP_URL and MAIL_FROM. In production it doesn't start without SMTP_URL.",
  },
  {
    path: ".env.example",
    edit: (text) => `${text.trimEnd()}

# Where people open the app. Links in emails start with it.
# ORIGIN=http://localhost:3000
# Without a server for email, \`bun run dev\` prints emails instead of sending them.
# SMTP_URL=smtps://user:password@smtp.example.com
# MAIL_FROM=my-app <hello@example.com>
`,
    byHand: "Note the settings ORIGIN, SMTP_URL and MAIL_FROM, which src/accounts.ts reads.",
  },
];

const nextFor = (
  page: PageKind | undefined,
) => `Nothing needs a login yet. For the routes that do, put this before them:

  .use(accounts.required)

Then c.get("user") is who sent the request.

${page ? page.accounts.next : WITHOUT_PAGE}

For rows that belong to someone, "bun run migration add-owner" makes a file for a column such as
owner_id TEXT REFERENCES moradon_accounts (id) ON DELETE CASCADE.`;

const WITHOUT_PAGE = `This project has no page in src/page/ that the forms could go into, so only the server's side was added.
Links in emails open /set-password#token and /confirm-email#token, at the address in ORIGIN. What is there has to
send the token to /api/account/set-password or /api/account/confirm-email. docs/accounts.md of moradon
lists all routes, and so does the page for app.docs, where you can try them.`;

export const ACCOUNTS: Addition = {
  name: "accounts",
  parts: (page) => ({
    templates: [
      "server/accounts",
      "server/add-accounts",
      ...(page ? [`${page.name}/accounts`, `${page.name}/add-accounts`] : []),
    ],
    changes: page ? [...CHANGES, OPEN_PAGE_EVERYWHERE, ...page.accounts.changes] : CHANGES,
    next: nextFor(page),
  }),
};
