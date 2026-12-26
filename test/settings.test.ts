import { expect, test } from "bun:test";
import * as v from "valibot";
import { z } from "zod";
import { InvalidSettingsError, settings } from "../src/index.ts";

test("settings have the types of their schemas", () => {
  const schemas = { URL: z.string(), SIZE: z.coerce.number().default(20), MODE: v.optional(v.string()) };
  const { URL, SIZE, MODE } = settings(schemas, { URL: "x", SIZE: "", OTHER: "y" });
  const size: number = SIZE;
  expect([URL, size, MODE]).toEqual(["x", 20, undefined]);
});

test("one error lists all that is wrong, without the values", () => {
  const read = () =>
    settings(
      { KEY: z.string(), URL: z.url(), SECRET: v.picklist(["a", "b"]), OK: z.string() },
      { URL: "nowhere", SECRET: "hunter2", OK: "fine" },
    );
  expect(read).toThrow(InvalidSettingsError);
  const { message } = (() => {
    try {
      read();
    } catch (error) {
      return error as Error;
    }
    throw new Error("nothing was wrong");
  })();
  expect(message).toContain("KEY is missing\n");
  expect(message).toContain("URL: ");
  expect(message).toContain("SECRET: ");
  expect(message).not.toContain("hunter2");
  expect(message).not.toContain("OK");
});
