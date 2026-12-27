import { packedApp } from "../packed.ts";
import { GUARD_VARIABLE, type Guarded } from "./protocol.ts";

/** How long to wait before another one takes the place of one that ended. */
const RESTART_MS = 1_000;

const start = (guarded: Guarded) =>
  Bun.spawn(
    packedApp()
      ? [process.execPath]
      : [process.execPath, "--smol", new URL("./guard.ts", import.meta.url).pathname],
    {
      env: { ...process.env, [GUARD_VARIABLE]: JSON.stringify(guarded) },
      stdio: ["pipe", "ignore", "inherit"],
    },
  );

/** Ends workers that hang when the supervisor itself is killed, which it can't do then. See `guard.ts`. */
export class GuardProcess {
  readonly #guarded: Guarded;
  #process: ReturnType<typeof start>;
  #pids: readonly number[] = [];
  #isStopped = false;

  constructor(guarded: Guarded) {
    this.#guarded = guarded;
    this.#process = this.#start();
  }

  get pid(): number {
    return this.#process.pid;
  }

  /** Tells it which workers there are now. */
  watch(pids: readonly number[]): void {
    this.#pids = pids;
    this.#tell();
  }

  stop(): void {
    this.#isStopped = true;
    this.#process.kill("SIGKILL");
  }

  #start() {
    const guard = start(this.#guarded);
    void guard.exited.then(async () => {
      if (this.#isStopped) return;
      await Bun.sleep(RESTART_MS);
      if (this.#isStopped) return;
      this.#process = this.#start();
      this.#tell();
    });
    return guard;
  }

  #tell(): void {
    try {
      const { stdin } = this.#process;
      stdin.write(`${JSON.stringify(this.#pids)}\n`);
      // It may have ended just now, and then the next one gets the list.
      Promise.resolve(stdin.flush()).catch(() => {});
    } catch {}
  }
}
