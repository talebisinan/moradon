import { type InputIssue, InvalidInputError } from "./errors.ts";
import { type MaybePromise, then } from "./maybe-promise.ts";

/**
 * A schema of Zod, Valibot, ArkType or any other library that follows https://standardschema.dev.
 * This is the part of that interface which is used here.
 */
export interface Schema<Input = unknown, Output = Input> {
  readonly "~standard": {
    readonly version: 1;
    readonly vendor: string;
    readonly validate: (value: unknown) => MaybePromise<Result<Output>>;
    readonly types?: { readonly input: Input; readonly output: Output } | undefined;
    /** Describes it for documents, by https://standardschema.dev/json-schema. */
    readonly jsonSchema?: DescribeSchema | undefined;
  };
}

interface DescribeSchema {
  readonly input: (options: { readonly target: "draft-2020-12" }) => Record<string, unknown>;
  readonly output: (options: { readonly target: "draft-2020-12" }) => Record<string, unknown>;
}

export type Result<Output> =
  { readonly value: Output; readonly issues?: undefined } | { readonly issues: readonly Issue[] };

interface Issue {
  readonly message: string;
  readonly path?: readonly (PropertyKey | { readonly key: PropertyKey })[] | undefined;
}

/** The inputs that a route checks before its handler runs. */
export interface Schemas {
  readonly json?: Schema;
  readonly query?: Schema;
  readonly param?: Schema;
}

export type InputSource = keyof Schemas;

/** What the documentation says of a route, besides what it knows from the schemas. */
export interface RouteDocs {
  /** A few words, such as `Write a note`. */
  readonly summary?: string;
  /** More, for those who want to know it all. */
  readonly description?: string;
  /** Routes with the same tag stand together. By default that is the first part of the path that isn't `api`. */
  readonly tag?: string;
  /** What it answers, by status, as a schema or in words. Nothing checks that replies are like that. */
  readonly replies?: Readonly<Record<number, Schema | string>>;
}

export interface RouteOptions extends Schemas {
  /** What `app.docs` shows of the route. With `false` it isn't there. */
  readonly docs?: RouteDocs | false;
}

export type TypesOf<S> = S extends Schema ? NonNullable<S["~standard"]["types"]> : never;

/** What a client has to send. */
export type InputsOf<S extends Schemas> = { [K in keyof S & InputSource]: TypesOf<S[K]>["input"] };

/** What the handler gets. */
export type OutputsOf<S extends Schemas> = { [K in keyof S & InputSource]: TypesOf<S[K]>["output"] };

/** Gives what the schema makes of the value, or throws an `InvalidInputError`. */
export function validate(
  source: InputSource | "message",
  schema: Schema,
  value: unknown,
): MaybePromise<unknown> {
  return then(schema["~standard"].validate(value), (result) => {
    if (result.issues) throw new InvalidInputError(source, describeIssues(result.issues));
    return result.value;
  });
}

export const describeIssues = (issues: readonly Issue[]): InputIssue[] => issues.map(describe);

function describe({ message, path = [] }: Issue): InputIssue {
  const keys = path.map((part) => String(typeof part === "object" ? part.key : part));
  return { path: keys.join("."), message };
}
