import type { Schema, TypesOf } from "./schema.ts";

type Settings<S extends Record<string, Schema>> = { readonly [K in keyof S]: TypesOf<S[K]>["output"] };

/** The settings aren't there, or aren't what the app needs. */
export class InvalidSettingsError extends Error {
  override readonly name = "InvalidSettingsError";
}

/**
 * Reads environment variables, and checks each by its schema:
 * `settings({ DATABASE_URL: z.string(), PAGE_SIZE: z.coerce.number().default(20) })`.
 *
 * If any are wrong, it throws one error that lists all of them, so call it where the app starts. An empty
 * variable counts as missing. The error doesn't contain the values, since they may be secret.
 */
export function settings<S extends Record<string, Schema<any, any>>>(
  schemas: S,
  variables: Readonly<Record<string, string | undefined>> = process.env,
): Settings<S> {
  const values: Record<string, unknown> = {};
  const problems: string[] = [];
  for (const [name, schema] of Object.entries(schemas)) {
    const text = variables[name] || undefined;
    const result = schema["~standard"].validate(text);
    if (result instanceof Promise) throw new TypeError(`the schema of ${name} has to work without waiting`);
    if (!result.issues) values[name] = result.value;
    else if (text === undefined) problems.push(`${name} is missing`);
    else {
      const messages = result.issues.map(({ message }) => message.replaceAll(text, "…"));
      problems.push(`${name}: ${messages.join(", ")}`);
    }
  }
  if (problems.length === 0) return Object.freeze(values) as Settings<S>;
  const list = problems.map((problem) => `  ${problem}`).join("\n");
  throw new InvalidSettingsError(`these environment variables need a look, perhaps in .env:\n${list}`);
}
