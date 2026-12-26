import { type FSWatcher, readdirSync, watch } from "node:fs";
import type { Subprocess } from "bun";
import { DEVELOPING_VARIABLE } from "../developing.ts";
import { UsageError } from "./usage-error.ts";

/** What to run the program again for. Bun looks after the code. */
const CAUSES = /\.sql$|^\.env(?:\.|$)/;

/** Editors write a file in several steps. */
const SETTLE_MS = 50;

/** How long the program may take to end. */
const MAX_STOP_MS = 3_000;

/**
 * Runs a program, and again whenever a file changes that it uses. Bun sees that by itself for code, and this does
 * it for migrations and `.env`. Gives the exit code, once the program has ended by itself or by Ctrl+C.
 */
export async function develop(file: string): Promise<number> {
  if (!(await Bun.file(file).exists())) throw new UsageError(`there is no ${file} in ${process.cwd()}`);
  let isStopping = false;
  let end = () => {};
  const stop = () => {
    isStopping = true;
    end();
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  let timer: Timer | undefined;
  const watchers = watchFolders((name) => {
    if (!CAUSES.test(name)) return;
    clearTimeout(timer);
    timer = setTimeout(() => end(), SETTLE_MS);
  });
  try {
    while (true) {
      const program = start(file);
      let wasAsked = false;
      end = () => {
        wasAsked = true;
        endSoon(program);
      };
      const code = await program.exited;
      if (isStopping) return 0;
      if (!wasAsked) return code;
    }
  } finally {
    clearTimeout(timer);
    for (const watcher of watchers) watcher.close();
  }
}

function start(file: string): Subprocess {
  return Bun.spawn([process.execPath, "--watch", "--no-clear-screen", file], {
    env: { ...process.env, [DEVELOPING_VARIABLE]: "1" },
    stdio: ["inherit", "inherit", "inherit"],
  });
}

function endSoon(program: Subprocess): void {
  program.kill("SIGTERM");
  const timer = setTimeout(() => program.kill("SIGKILL"), MAX_STOP_MS);
  void program.exited.then(() => clearTimeout(timer));
}

/** Watches the project's folders, but not the many files of its packages. */
function watchFolders(onChange: (name: string) => void): FSWatcher[] {
  const folders = readdirSync(".", { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name !== "node_modules" && !entry.name.startsWith("."))
    .map(({ name }) => name);
  return [
    watch(".", (_, file) => file && onChange(file)),
    ...folders.map((folder) => watch(folder, { recursive: true }, (_, file) => file && onChange(file))),
  ];
}
