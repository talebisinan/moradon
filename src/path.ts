export type Path = `/${string}`;

/** The names of a path's parameters: `"id" | "*"` for `/users/:id/*`. */
export type ParamsOf<P extends string> = string extends P
  ? string
  : P extends `${infer Segment}/${infer Rest}`
    ? ParamOf<Segment> | ParamsOf<Rest>
    : ParamOf<P>;

type ParamOf<Segment extends string> = Segment extends `:${infer Name}`
  ? Name
  : Segment extends "*"
    ? "*"
    : never;

/** The path of a route once its app is mounted at a prefix. */
export type Join<Prefix extends string, P extends string> = Prefix extends "/"
  ? P
  : P extends "/"
    ? Prefix
    : `${Prefix}${P}`;

export function join(prefix: string, path: string): string {
  if (prefix === "/") return path;
  return path === "/" ? prefix : prefix + path;
}

export function checkPath(path: string): void {
  if (!path.startsWith("/")) throw new TypeError(`a path has to start with "/", unlike "${path}"`);
}
