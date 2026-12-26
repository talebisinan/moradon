import type { AnyApp } from "../app.ts";
import type { SharedListener } from "../cluster/supervisor.ts";
import type { Door } from "./app-server.ts";

/** How a server's way in over shared memory differs from others. */
export interface DoorSettings {
  /** Whether this is one of the processes of a supervisor. */
  readonly isOneOfMany: boolean;
  /** How long a request may take if no `timeout` says otherwise. */
  readonly requestMs: number;
}

interface SharedMemory {
  openDoor(app: AnyApp, path: string, settings: DoorSettings): Promise<Door>;
  listenForWorkers(path: string): SharedListener;
}

/**
 * Loads what needs the package `shm-transport`, which most apps don't have. The modules are named in a way that
 * TypeScript doesn't follow, or it would miss that package in all of those apps.
 */
export async function loadSharedMemory(): Promise<SharedMemory> {
  const load = (file: string) => import(new URL(file, import.meta.url).href);
  const [{ openDoor }, { listenForWorkers }] = await Promise.all([
    load("../shm/door.ts"),
    load("../shm/shared-listener.ts"),
  ]);
  return { openDoor, listenForWorkers };
}
