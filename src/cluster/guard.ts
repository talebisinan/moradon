/**
 * The program of a small process beside the workers. When their supervisor is killed, workers stop by themselves,
 * except for one that hangs: it notices nothing, and would keep the port. This ends such a worker.
 */
import { readFileSync, rmSync } from "node:fs";
import { log } from "../log.ts";
import { GUARD_VARIABLE, type Guarded } from "./protocol.ts";

/** How often to look whether the workers have ended. */
const CHECK_MS = 100;

const { folder, stopMs } = JSON.parse(process.env[GUARD_VARIABLE]!) as Guarded;
// These go to every process of a terminal or a service, but the supervisor decides when this ends.
for (const signal of ["SIGINT", "SIGHUP", "SIGTERM"]) process.on(signal, () => {});

/** When a process started, as Linux counts it. With its id, that tells it from a later one with the same id. */
function startOf(pid: number): string | undefined {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    // The name in brackets before these may have spaces.
    return stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19];
  } catch {
    return undefined;
  }
}

function isAlive(pid: number, start: string | undefined): boolean {
  if (startOf(pid) !== start) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

let workers = new Map<number, string | undefined>();
for await (const line of console) {
  // The last one is empty, or cut off if the supervisor was killed while it wrote.
  if (!line.endsWith("]")) continue;
  const pids: number[] = JSON.parse(line);
  workers = new Map(pids.map((pid) => [pid, workers.get(pid) ?? startOf(pid)]));
}

// The supervisor has gone, or this would have been killed before.
const end = performance.now() + stopMs;
const left = () => [...workers].filter(([pid, start]) => isAlive(pid, start));
while (left().length > 0 && performance.now() < end) await Bun.sleep(CHECK_MS);
for (const [pid] of left()) {
  log.error(`process ${pid} was hung after its supervisor had gone, so it was killed`);
  process.kill(pid, "SIGKILL");
}
rmSync(folder, { recursive: true, force: true });
process.exit(0);
