/** Whether this is the content type of JSON, such as `application/json` or `application/problem+json`. */
export function isJson(contentType: string | null | undefined): boolean {
  return /^\s*application\/([\w.-]+\+)?json\s*(;|$)/i.test(contentType ?? "");
}

type NotInJson = ((...args: never[]) => unknown) | symbol;

/** What is left of a `T` that was turned into JSON and back. A `Date` is a string then, for example. */
export type Jsonify<T> = 0 extends 1 & T
  ? T
  : T extends { toJSON(): infer J }
    ? Jsonify<J>
    : T extends string | number | boolean | null | undefined
      ? T
      : T extends NotInJson | bigint
        ? never
        : T extends readonly unknown[]
          ? { [K in keyof T]: Jsonify<T[K]> }
          : T extends object
            ? {
                [K in keyof T as K extends symbol ? never : T[K] extends NotInJson ? never : K]: Jsonify<
                  T[K]
                >;
              }
            : T;
