import type { Schema } from "../schema.ts";

const MAX_EMAIL_LENGTH = 254;
/** Nobody needs more, and hashing much longer ones would only keep the server busy. */
const MAX_PASSWORD_LENGTH = 256;
/** Only opening a link shows that an address is right, so this only finds slips. */
const EMAIL = /^[^\s@<>(),;:"\\[\]]+@[^\s@<>(),;:"\\[\]]+\.[^\s@<>(),;:"\\[\]]+$/;

export const normalizeEmail = (email: string) => email.trim().toLowerCase();

/** Gives what is wrong with a text, or nothing. */
type Check = (text: string) => string | undefined;

/** How documents describe the fields. */
const DESCRIPTIONS = {
  email: { type: "string", format: "email", maxLength: MAX_EMAIL_LENGTH },
  password: { type: "string", maxLength: MAX_PASSWORD_LENGTH },
  newPassword: { type: "string", maxLength: MAX_PASSWORD_LENGTH },
  token: { type: "string", description: "What comes after the # in the link" },
};

const checks = {
  email: (text) => {
    const email = normalizeEmail(text);
    return email.length <= MAX_EMAIL_LENGTH && EMAIL.test(email) ? undefined : "this is no email address";
  },
  // Whether a new one is long enough depends on the app.
  password: (text) => (text.length > MAX_PASSWORD_LENGTH ? "the password is too long" : undefined),
  newPassword: (text) => (text.length > MAX_PASSWORD_LENGTH ? "the password is too long" : undefined),
  token: (text) => (text.length > MAX_PASSWORD_LENGTH ? "this is no token" : undefined),
} satisfies Record<string, Check>;

type Field = keyof typeof checks;

export const EMAIL_ONLY = fields("email");
export const EMAIL_AND_PASSWORD = fields("email", "password");
export const TOKEN_ONLY = fields("token");
export const TOKEN_AND_NEW_PASSWORD = fields("token", "newPassword");
export const BOTH_PASSWORDS = fields("password", "newPassword");

/** Describes what a route answers. It checks nothing. */
const described = (schema: Record<string, unknown>): Schema => ({
  "~standard": {
    version: 1,
    vendor: "moradon",
    validate: (value) => ({ value }),
    jsonSchema: { input: () => schema, output: () => schema },
  },
});

const TIME = { type: "integer", description: "In milliseconds since 1970" };

export const USER = described({
  type: "object",
  properties: { id: { type: "string" }, email: { type: "string", format: "email" }, createdAt: TIME },
  required: ["id", "email", "createdAt"],
});

export const DEVICES = described({
  type: "array",
  items: {
    type: "object",
    properties: {
      id: { type: "string" },
      name: { type: "string", description: "Such as Firefox on Windows" },
      ip: { type: ["string", "null"] },
      createdAt: TIME,
      lastSeenAt: TIME,
      isThisOne: { type: "boolean", description: "Whether it sent this request" },
    },
    required: ["id", "name", "ip", "createdAt", "lastSeenAt", "isThisOne"],
  },
});

/** Checks an object of texts. It is a schema like any other, without the need for a library. */
function fields<F extends Field>(...names: F[]): Schema<Record<F, string>> {
  const describe = () => ({
    type: "object",
    properties: Object.fromEntries(names.map((name) => [name, DESCRIPTIONS[name]])),
    required: names,
  });
  return {
    "~standard": {
      version: 1,
      jsonSchema: { input: describe, output: describe },
      vendor: "moradon",
      validate: (value) => {
        const object = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
        const issues = names.flatMap((name) => {
          const text = object[name];
          const message = typeof text === "string" ? checks[name](text) : "this has to be a text";
          return message === undefined ? [] : [{ message, path: [name] }];
        });
        if (issues.length > 0) return { issues };
        return { value: Object.fromEntries(names.map((name) => [name, object[name]])) as Record<F, string> };
      },
    },
  };
}
