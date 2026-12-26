/** An error that has a status of its own. Its message is sent to the client. */
export class HttpError extends Error {
  override readonly name: string = "HttpError";
  readonly headers: Readonly<Record<string, string>>;

  constructor(
    readonly status: number,
    message: string,
    options: ErrorOptions & { readonly headers?: Readonly<Record<string, string>> } = {},
  ) {
    super(message, options);
    this.headers = options.headers ?? {};
  }
}

/** One thing that is wrong with an input. */
export interface InputIssue {
  /** Where in the input, such as `items.0.price`. */
  readonly path: string;
  readonly message: string;
}

/** An input that its schema refused. */
export class InvalidInputError extends HttpError {
  override readonly name = "InvalidInputError";

  constructor(
    readonly source: "json" | "query" | "param" | "message",
    readonly issues: readonly InputIssue[],
  ) {
    super(400, `invalid ${source}`);
  }
}
