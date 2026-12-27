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
  /** The match for every path that ends here, if there are no parameters. */
  readonly fixed: Match<T> | undefined;
}

const leafOf = <T>(value: T, names: readonly string[]): Leaf<T> => ({
  value,
  names,
  fixed: names.length === 0 ? { value, names, values: [] } : undefined,
});

/** Up to this many fixed segments are compared one by one, since that takes less time than hashing one of them. */
const MOST_COMPARED = 8;

/** The routes that agree up to some segment of the path. */
class Node<T> {
  readonly children = new Map<string, Node<T>>();
  /** The same children, for as long as they are few. */
  readonly few: { readonly segment: string; readonly child: Node<T> }[] = [];
  param: Node<T> | undefined;
  leaf: Leaf<T> | undefined;
  wildcard: Leaf<T> | undefined;
}

/**
 * Finds the value for a path. For each segment, a fixed one goes before a parameter, and that before `*`, so
 * the order in which routes are added doesn't matter.
 */
export class Router<T> {
  readonly #root = new Node<T>();
  /** Paths without parameters. */
  readonly #fixed = new Set<string>();

  /**
   * Adds a pattern, such as `/users/:id` or `/files/*`. A `*` has to come last. It stands for the rest of the
   * path, which may be empty. The same pattern can be added twice only if the later value may replace the first.
   */
  add(pattern: string, value: T, mayReplace = false): void {
    checkPath(pattern);
    const segments = pattern.slice(1).split("/");
    const names: string[] = [];
    let node = this.#root;
    for (const [i, segment] of segments.entries()) {
      if (segment === "*") {
        if (i < segments.length - 1) throw new TypeError(`"*" has to come last, unlike in "${pattern}"`);
        if (node.wildcard && !mayReplace) throw duplicate(pattern);
        node.wildcard = leafOf(value, [...names, "*"]);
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
          node.few.push({ segment: key, child });
        }
        node = child;
      }
    }
    if (node.leaf && !mayReplace) throw duplicate(pattern);
    node.leaf = leafOf(value, names);
    if (names.length === 0) this.#fixed.add(encodeURI(pattern));
  }

  /** Finds the path in `text` between `start` and `end`, which spares cutting it out of a URL. */
  find(text: string, start = 0, end = text.length): Match<T> | undefined {
    return search(this.#root, text, start + 1, end, 0);
  }

  /** Whether there is a value for the path. Asking several routers for the same string takes less time than `find`. */
  has(path: string): boolean {
    return this.#fixed.has(path) || this.find(path) !== undefined;
  }
}

/**
 * Looks below `node` for the part of the path from `start` to `end`. `count` is how many parameters there are so
 * far. Their values are filled in on the way back, so that a wrong way costs none.
 */
function search<T>(
  node: Node<T>,
  text: string,
  start: number,
  end: number,
  count: number,
): Match<T> | undefined {
  // A path that has ended starts past its end, while one that ends in a slash has an empty segment left.
  if (start > end) {
    const { leaf } = node;
    if (leaf) return leaf.fixed ?? { value: leaf.value, names: leaf.names, values: new Array(count) };
  } else {
    const { few, param } = node;
    let match: Match<T> | undefined;
    if (few.length <= MOST_COMPARED) {
      for (let i = 0; i < few.length; i++) {
        const { segment, child } = few[i]!;
        if (isSegment(segment, text, start, end)) {
          match = search(child, text, start + segment.length + 1, end, count);
          break;
        }
      }
    } else {
      const stop = segmentEnd(text, start, end);
      const child = node.children.get(text.slice(start, stop));
      if (child) match = search(child, text, stop + 1, end, count);
    }
    if (match) return match;
    if (param) {
      const stop = segmentEnd(text, start, end);
      if (stop > start) {
        match = search(param, text, stop + 1, end, count + 1);
        if (match) {
          (match.values as string[])[count] = text.slice(start, stop);
          return match;
        }
      }
    }
  }
  const { wildcard } = node;
  if (!wildcard) return undefined;
  const values = new Array<string>(count + 1);
  values[count] = text.slice(start, Math.max(start, end));
  return { value: wildcard.value, names: wildcard.names, values };
}

/** Whether this is the whole segment at `start`. */
function isSegment(segment: string, text: string, start: number, end: number): boolean {
  const { length } = segment;
  const stop = start + length;
  if (stop > end || (stop < end && text.charCodeAt(stop) !== SLASH)) return false;
  for (let i = 0; i < length; i++) if (text.charCodeAt(start + i) !== segment.charCodeAt(i)) return false;
  return true;
}

function segmentEnd(text: string, start: number, end: number): number {
  const slash = text.indexOf("/", start);
  return slash < 0 || slash > end ? end : slash;
}

const SLASH = 47;

function duplicate(pattern: string): TypeError {
  return new TypeError(`there already is a route for "${pattern}"`);
}
