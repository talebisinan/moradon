/** What a thread is asked to do. */
export interface Task {
  readonly id: number;
  /** The module that has the function. */
  readonly module: string;
  readonly name: string;
  readonly args: readonly unknown[];
}

/** An `HttpError`, which would arrive as a plain `Error` otherwise. */
export interface SentHttpError {
  readonly status: number;
  readonly message: string;
  readonly headers: Readonly<Record<string, string>>;
}

export type Outcome = { readonly id: number } & (
  | { readonly value: unknown }
  | { readonly error: unknown }
  | { readonly httpError: SentHttpError }
);
