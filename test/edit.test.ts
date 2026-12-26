import { expect, test } from "bun:test";
import { addImport, allOf, extendFunction, replaceOnce } from "../src/cli/edit.ts";

test("an import comes after the others, however long they are", () => {
  const add = addImport('import { x } from "./x.ts";');
  expect(add('import a from "a";\nimport {\n  b,\n  c,\n} from "b"; // why\n\ncode();')).toBe(
    'import a from "a";\nimport {\n  b,\n  c,\n} from "b"; // why\nimport { x } from "./x.ts";\n\ncode();',
  );
  expect(add('import "a.css";\ncode();')).toBe('import "a.css";\nimport { x } from "./x.ts";\ncode();');
  expect(add("code();")).toBeUndefined();
});

test("a function gets a parameter and a line, whatever it had", () => {
  const extend = extendFunction("f", "z = 1", "use(z);");
  expect(extend("function f() {\n}")).toBe("function f(z = 1) {\n  use(z);\n}");
  expect(extend("export function f(\n  a: () => void,\n  b = ')',\n): App<X> {\n  go();\n}")).toBe(
    "export function f(\n  a: () => void,\n  b = ')', z = 1): App<X> {\n  use(z);\n  go();\n}",
  );
  expect(extend("const f = () => {}")).toBeUndefined();
  expect(extend("function f(a")).toBeUndefined();
});

test("nothing is replaced where it isn't clear what", () => {
  const edit = replaceOnce(/b/, () => "x");
  expect(edit("abc")).toBe("axc");
  expect(edit("bb")).toBeUndefined();
  expect(edit("a")).toBeUndefined();
  expect(
    allOf(
      edit,
      replaceOnce(/nothing/, () => ""),
    )("abc"),
  ).toBeUndefined();
});
