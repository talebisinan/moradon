import type { Edit } from "./edit.ts";

/** A change of a file that the project has, and what to say if it has to be done by hand. */
export interface Change {
  readonly path: string;
  readonly edit: Edit;
  readonly byHand: string;
}
