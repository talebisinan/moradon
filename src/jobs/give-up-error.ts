/** Throw this from a job that trying again wouldn't help. */
export class GiveUpError extends Error {
  override readonly name = "GiveUpError";
}
