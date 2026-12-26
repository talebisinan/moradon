import { expect, test } from "bun:test";

const read = (path: string) => Bun.file(new URL(`../${path}`, import.meta.url)).text();

// The speed-up over shared memory that is claimed in words is one of latency, not of
// requests per second, so each claim has to say so, and to match the medians.
test("claims about shared memory say that they are about one request at a time", async () => {
  const rows = (await read("docs/speed.md"))
    .split("\n")
    .map((line) => line.split("|").map((cell) => cell.replaceAll("*", "").trim()));
  const medians = (connection: string) =>
    rows.filter((cells) => cells[1] === connection).map((cells) => Number.parseFloat(cells[2]!));
  const shared = medians("Shared memory");
  const ratios = medians("HTTP").map((median, i) => median / shared[i]!);
  expect(ratios).toHaveLength(2);
  const claimed = `${Math.round(Math.min(...ratios))} to ${Math.round(Math.max(...ratios))} times`;

  for (const path of ["README.md", "docs/speed.md"]) {
    const claims = (await read(path)).split("\n").filter((line) => /\d+ to \d+ times/.test(line));
    expect(claims.length).toBeGreaterThan(0);
    for (const claim of claims) {
      expect(claim).toContain("one request at a time");
      expect(claim).toContain(`${claimed} faster`);
    }
  }
});
