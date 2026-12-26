import { client, http } from "moradon/client";
import type { MyApp } from "../create-app.ts";

export const api = client<MyApp>(http(location.origin));

interface Answer {
  readonly ok: boolean;
  readonly status: number;
  readonly body: unknown;
}

/** Gives what to tell the user about an answer, or nothing if all went well. */
export function problemOf({ ok, status, body }: Answer): string | undefined {
  if (ok) return undefined;
  if (status === 429) return "That was too often. Try again later.";
  const { error, issues } = (body ?? {}) as { error?: string; issues?: { message: string }[] };
  return issues?.[0]?.message ?? error ?? "Something went wrong. Try again later.";
}
