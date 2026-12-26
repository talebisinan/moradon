import type { AnyApp } from "../app.ts";
import { SHM_DESCRIPTOR } from "../cluster/protocol.ts";
import type { Door } from "../serving/app-server.ts";
import type { DoorSettings } from "../serving/load-shared-memory.ts";
import { ShmServer } from "./server.ts";

/** Serves an app over shared memory, on the supervisor's socket if this is one of its processes. */
export async function openDoor(
  app: AnyApp,
  path: string,
  { isOneOfMany, requestMs }: DoorSettings,
): Promise<Door> {
  const listen = isOneOfMany ? { fd: SHM_DESCRIPTOR } : { path };
  const server = await ShmServer.start(app, listen, requestMs);
  return { close: () => server.stop(), force: () => server.force() };
}
