/** Keeps the processor busy for that long. */
export function compute(milliseconds: number): number {
  const end = performance.now() + milliseconds;
  let count = 0;
  while (performance.now() < end) count++;
  return count;
}
