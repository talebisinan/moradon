#!/usr/bin/env bun
/** The command `moradon`. */
import { type ParseArgsConfig, parseArgs } from "node:util";
import { PAGES_FOLDER } from "../serving/built-pages.ts";
import { ACCOUNTS } from "./add-accounts.ts";
import { add } from "./addition.ts";
import { buildExecutable, buildPagesOf } from "./build.ts";
import { develop } from "./develop.ts";
import { addMigration } from "./migration.ts";
import { createProject, type ProjectOptions } from "./new.ts";
import { pageKind } from "./pages/pages.ts";
import { UsageError } from "./usage-error.ts";

const USAGE = `Usage:
  moradon new <folder>        make a project
    --accounts                with sign-up, login and all that belongs to accounts
    --page react              with a page, in React
  moradon add accounts        add sign-up and login to the project in this folder
  moradon dev [file]          run a project, and again when a file changes (src/main.ts)
  moradon build [file]        pack a project into one executable in dist/, compiled ahead of time (src/main.ts)
    --asset <path>            with a file or folder that the app reads, besides migrations/. Can be repeated
    --pages                   build only the pages, so that "bun src/main.ts" doesn't have to
  moradon migration <name>    add a file for a change of the database, in migrations/`;

const ADDITIONS = new Map([ACCOUNTS].map((addition) => [addition.name, addition]));

async function run(words: readonly string[]): Promise<number> {
  if (words[0] === "new") {
    const { folder, ...options } = readNew(words.slice(1));
    await createProject(folder, options);
    return 0;
  }
  if (words[0] === "build") {
    await build(words.slice(1));
    return 0;
  }
  const [command, argument, ...rest] = words;
  if (rest.length > 0) throw new UsageError(USAGE);
  switch (command) {
    case "add": {
      const addition = ADDITIONS.get(argument ?? "");
      if (!addition) {
        const names = [...ADDITIONS.keys()].map((name) => `"moradon add ${name}"`).join(" and ");
        throw new UsageError(`there is only ${names}\n\n${USAGE}`);
      }
      await add(addition, ".");
      return 0;
    }
    case "dev":
      return develop(argument ?? "src/main.ts");
    case "migration":
      if (!argument) throw new UsageError(USAGE);
      console.log(`made ${await addMigration(argument, "migrations")}`);
      return 0;
    case undefined:
    case "help":
    case "--help":
      console.log(USAGE);
      return 0;
    default:
      throw new UsageError(`there is no command "${command}"\n\n${USAGE}`);
  }
}

async function build(words: readonly string[]): Promise<void> {
  const { values, positionals } = parse(words, {
    asset: { type: "string", multiple: true, default: [] },
    pages: { type: "boolean", default: false },
  });
  const [file = "src/main.ts", ...rest] = positionals;
  if (rest.length > 0) throw new UsageError(USAGE);
  if (values.pages) {
    const count = await buildPagesOf(file);
    console.log(count === 0 ? "this project has no pages" : `built the pages in ${PAGES_FOLDER}`);
    return;
  }
  const executable = await buildExecutable({ file, assets: values.asset });
  const megabytes = (Bun.file(executable).size / 1e6).toFixed(0);
  console.log(`made ${executable} (${megabytes} MB). It runs without Bun and without this folder`);
}

function readNew(words: readonly string[]): ProjectOptions & { readonly folder: string } {
  const { values, positionals } = parse(words, {
    accounts: { type: "boolean", default: false },
    page: { type: "string" },
  });
  const [folder, ...rest] = positionals;
  if (!folder || rest.length > 0) throw new UsageError(USAGE);
  const page = values.page === undefined ? undefined : pageKind(values.page);
  return { folder, withAccounts: values.accounts, page };
}

function parse<O extends NonNullable<ParseArgsConfig["options"]>>(words: readonly string[], options: O) {
  try {
    return parseArgs({ args: [...words], allowPositionals: true, options });
  } catch (error) {
    throw new UsageError(`${(error as Error).message}\n\n${USAGE}`);
  }
}

try {
  process.exit(await run(process.argv.slice(2)));
} catch (error) {
  if (!(error instanceof UsageError)) throw error;
  console.error(error.message);
  process.exit(1);
}
