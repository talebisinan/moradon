/** The packages of a project, of which the framework is one. */
import { mkdir, readdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import { PACKAGE } from "./template.ts";
import { UsageError } from "./usage-error.ts";

const FROM_VENDOR = /^file:(?:\.\/)?vendor\//;

type Description = Record<string, any>;

const descriptionOf = (project: string) => Bun.file(join(project, "package.json"));

export const readDescription = (project: string): Promise<Description> => descriptionOf(project).json();

export const writeDescription = (project: string, description: Description) =>
  Bun.write(descriptionOf(project), `${JSON.stringify(description, undefined, 2)}\n`);

/**
 * Puts the framework itself into the project, since npm doesn't have it. So the project also works on other
 * machines and in Docker.
 */
export async function vendorFramework(project: string): Promise<void> {
  const vendor = join(project, "vendor");
  await mkdir(vendor, { recursive: true });
  await runBun(["pm", "pack", "--quiet", "--ignore-scripts", "--destination", vendor], PACKAGE);
  const { version } = await readDescription(PACKAGE);
  const archive = (await readdir(vendor)).find((name) => name === `moradon-${version}.tgz`);
  if (!archive) throw new Error("the framework wasn't packed");
  const description = await readDescription(project);
  const dependencies = { moradon: "", ...description.dependencies };
  dependencies.moradon = `file:./vendor/${archive}`;
  await writeDescription(project, { ...description, dependencies });
}

/** Whether the project has the framework in `vendor/`, but not the one that runs this command. */
export async function hasOtherFramework(project: string): Promise<boolean> {
  const { dependencies = {} } = await readDescription(project);
  if (!FROM_VENDOR.test(dependencies.moradon ?? "")) return false;
  const installed = await realpath(join(project, "node_modules/moradon")).catch(() => undefined);
  return installed !== (await realpath(PACKAGE));
}

/** With `isForced`, it also notices an archive that has changed but kept its name. */
export const installPackages = (project: string, isForced = false) =>
  runBun(isForced ? ["install", "--force"] : ["install"], project);

async function runBun(command: readonly string[], cwd: string): Promise<void> {
  const { exited, stderr } = Bun.spawn([process.execPath, ...command], {
    cwd,
    stdout: "ignore",
    stderr: "pipe",
  });
  const [code, errors] = await Promise.all([exited, new Response(stderr).text()]);
  if (code !== 0) throw new UsageError(`"bun ${command.join(" ")}" failed:\n${errors}`);
}
