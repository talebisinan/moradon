import { createHash, randomBytes } from "node:crypto";

const ID = /^[\w-]{43}$/;

/** Makes a secret that nobody can guess, for a cookie or a link. */
export const createSecret = () => randomBytes(32).toString("base64url");

/** What to store of a secret, so that whoever reads the database can't use it. */
export const hashSecret = (secret: string) => createHash("sha256").update(secret).digest("base64url");

export const isSecret = (text: string | undefined): text is string => text !== undefined && ID.test(text);
