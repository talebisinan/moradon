import type { Change } from "../change.ts";

/** What some feature adds to the pages of a kind. */
export interface PageFeature {
  readonly changes: readonly Change[];
  /** What to know about it, in full sentences. */
  readonly next: string;
}

/**
 * What the page of a project is made with. The files are in `templates/`, in a folder with its name:
 *
 * - `base`: for a new project. Its `package.json` and `tsconfig.json` have only what the page needs.
 * - `accounts`: the forms, and `src/page/api.ts`, which calls the server.
 * - `new-accounts`: goes over `base` if a new project has accounts.
 * - `add-accounts`: goes with `accounts` into a project that has a page already.
 *
 * All of them start at `src/page/index.html`.
 */
export interface PageKind {
  /** What comes after `--page`. */
  readonly name: string;
  readonly title: string;
  /** The package that shows that a project has a page of this kind. */
  readonly dependency: string;
  readonly accounts: PageFeature;
}
