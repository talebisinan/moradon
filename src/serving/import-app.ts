import { type AnyApp, App } from "../app.ts";

/** Loads a module whose default export is an app. */
export async function importApp(module: URL | string): Promise<AnyApp> {
  const { default: app } = await import(String(module));
  if (!(app instanceof App)) throw new TypeError(`the default export of ${module} has to be an App`);
  return app;
}
