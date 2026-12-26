import { bindListener } from "shm-transport";
import type { SharedListener } from "../cluster/supervisor.ts";

/** Listens at a path without taking anyone in, which is up to the processes that get the descriptor. */
export function listenForWorkers(path: string): SharedListener {
  return bindListener(path);
}
