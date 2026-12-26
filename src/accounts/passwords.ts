import { createSecret } from "../session-id.ts";

/** What OWASP recommends at least: https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html */
const ALGORITHM = { algorithm: "argon2id", memoryCost: 19_456, timeCost: 2 } as const;

/** Keyboards write some letters in different ways, which look the same. */
const normalize = (password: string) => password.normalize("NFKC");

export const hashPassword = (password: string) => Bun.password.hash(normalize(password), ALGORITHM);

let decoy: Promise<string> | undefined;

/** Checks a password. Without a hash it takes as long, so that nobody can tell which accounts there are. */
export async function isPassword(password: string, hash: string | undefined): Promise<boolean> {
  decoy ??= hashPassword(createSecret());
  const isRight = await Bun.password.verify(normalize(password), hash ?? (await decoy));
  return isRight && hash !== undefined;
}
