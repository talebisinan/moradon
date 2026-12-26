import { describe, expect, test } from "bun:test";
import { Router } from "../src/router.ts";

function routerOf(...patterns: string[]): Router<string> {
  const router = new Router<string>();
  for (const pattern of patterns) router.add(pattern, pattern);
  return router;
}

function find(router: Router<string>, path: string): [string, Record<string, string>] | undefined {
  const match = router.find(path);
  return match && [match.value, Object.fromEntries(match.names.map((name, i) => [name, match.values[i]!]))];
}

describe("Router", () => {
  test("prefers fixed segments, then parameters, then the rest, in any order of adding", () => {
    const patterns = ["/a/*", "/a/:x", "/a/b", "/a/:x/c", "/a/b/d"];
    for (const router of [routerOf(...patterns), routerOf(...patterns.toReversed())]) {
      expect(find(router, "/a/b")).toEqual(["/a/b", {}]);
      expect(find(router, "/a/z")).toEqual(["/a/:x", { x: "z" }]);
      expect(find(router, "/a/b/c")).toEqual(["/a/:x/c", { x: "b" }]);
      expect(find(router, "/a/b/e")).toEqual(["/a/*", { "*": "b/e" }]);
      expect(find(router, "/a/z/y/x")).toEqual(["/a/*", { "*": "z/y/x" }]);
      expect(find(router, "/a")).toEqual(["/a/*", { "*": "" }]);
      expect(find(router, "/")).toBeUndefined();
    }
  });

  test("lets routes name the same segment differently", () => {
    const router = routerOf("/u/:id", "/u/:name/posts/:post");
    expect(find(router, "/u/1")).toEqual(["/u/:id", { id: "1" }]);
    expect(find(router, "/u/1/posts/2")).toEqual(["/u/:name/posts/:post", { name: "1", post: "2" }]);
  });

  test("tells a trailing slash apart, and has no empty parameters", () => {
    const router = routerOf("/", "/a", "/a/:x");
    expect(find(router, "/a/")).toBeUndefined();
    expect(find(router, "//")).toBeUndefined();
    expect(find(router, "/")).toEqual(["/", {}]);
  });

  test("matches percent-encoded paths", () => {
    expect(find(routerOf("/café"), "/caf%C3%A9")).toEqual(["/café", {}]);
  });

  test("refuses bad and duplicate patterns", () => {
    expect(() => routerOf("a")).toThrow('start with "/"');
    expect(() => routerOf("/*/a")).toThrow("come last");
    expect(() => routerOf("/:a/:a")).toThrow("bad parameter");
    expect(() => routerOf("/:")).toThrow("bad parameter");
    expect(() => routerOf("/:a", "/:b")).toThrow("already is a route");
    expect(() => routerOf("/*", "/*")).toThrow("already is a route");
  });
});
