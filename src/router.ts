import { checkPath } from "./path.ts";

export interface Match<T> {
  readonly value: T;
  /** The names of the parameters, and what each stands for in the path, still percent-encoded. */
  readonly names: readonly string[];
  readonly values: readonly string[];
}

interface Leaf<T> {
  readonly value: T;
  readonly names: readonly string[];
}

/** The routes that agree up to some segment of the path. */
class Node<T> {
  readonly children = new Map<string, Node<T>>();
  param: Node<T> | undefined;
  leaf: Leaf<T> | undefined;
  wildcard: Leaf<T> | undefined;
}

/**
 * Finds the value for a path. For each segment, a fixed one goes before a parameter, and that before `*`, so
 * the order in which routes are added doesn't matter.
 */
export class Router<T> {
  /** Paths without parameters, which need no search. */
  readonly #fixed = new Map<string, Match<T>>();
  readonly #root = new Node<T>();

  /**
   * Adds a pattern, such as `/users/:id` or `/files/*`. A `*` has to come last. It stands for the rest of the
   * path, which may be empty.
   */
  add(pattern: string, value: T): void {
    checkPath(pattern);
    const segments = pattern.slice(1).split("/");
    const names: string[] = [];
    let node = this.#root;
    for (const [i, segment] of segments.entries()) {
      if (segment === "*") {
        if (i < segments.length - 1) throw new TypeError(`"*" has to come last, unlike in "${pattern}"`);
        if (node.wildcard) throw duplicate(pattern);
        node.wildcard = { value, names: [...names, "*"] };
        return;
      }
      if (segment.startsWith(":")) {
        const name = segment.slice(1);
        if (!name || names.includes(name)) throw new TypeError(`bad parameter "${segment}" in "${pattern}"`);
        names.push(name);
        node.param ??= new Node();
        node = node.param;
      } else {
        // A request's path is percent-encoded.
        const key = encodeURI(segment);
        let child = node.children.get(key);
        if (!child) {
          child = new Node();
          node.children.set(key, child);
        }
        node = child;
      }
    }
    if (node.leaf) throw duplicate(pattern);
    node.leaf = { value, names };
    if (names.length === 0) this.#fixed.set(encodeURI(pattern), { value, names, values: [] });
  }

  find(path: string): Match<T> | undefined {
    return this.#fixed.get(path) ?? search(this.#root, path, 1, []);
  }
}

/** Looks below `node` for the part of the path that starts at `start`. `values` are the parameters so far. */
function search<T>(node: Node<T>, path: string, start: number, values: string[]): Match<T> | undefined {
  // A path that has ended starts past its end, while one that ends in a slash has an empty segment left.
  if (start > path.length) {
    const leaf = node.leaf;
    if (leaf) return { value: leaf.value, names: leaf.names, values };
  } else {
    const slash = path.indexOf("/", start);
    const end = slash < 0 ? path.length : slash;
    const segment = path.slice(start, end);
    const child = node.children.get(segment);
    const match = child && search(child, path, end + 1, values);
    if (match) return match;
    if (node.param && segment) {
      const count = values.length;
      values.push(segment);
      const match = search(node.param, path, end + 1, values);
      if (match) return match;
      values.length = count;
    }
  }
  const wildcard = node.wildcard;
  return wildcard && { value: wildcard.value, names: wildcard.names, values: [...values, path.slice(start)] };
}

function duplicate(pattern: string): TypeError {
  return new TypeError(`there already is a route for "${pattern}"`);
}
