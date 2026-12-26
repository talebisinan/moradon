import { log } from "../log.ts";
import { EventsReply, type Reply } from "../reply.ts";
import { CloseCode, UpgradeReply } from "../socket.ts";

const CHECK_MS = 5_000;
const MAX_PER_QUERY = 1_000;

interface Connection {
  readonly sessionId: string;
  /** Whether it was there at the last check. Until then, a socket may not be open yet. */
  wasChecked: boolean;
  readonly isOpen: () => boolean;
  readonly close: () => void;
}

/** Gives those of the sessions that are still there. */
type FindLive = (sessionIds: readonly string[]) => Promise<ReadonlySet<string>>;

/**
 * Sockets and events of those who are logged in. They only have to show their cookie at the start, so this
 * looks every few seconds whether their login is still there. It may have ended in another process.
 */
export class LiveConnections {
  readonly #findLive: FindLive;
  readonly #connections = new Set<Connection>();
  #timer: Timer | undefined;

  constructor(findLive: FindLive) {
    this.#findLive = findLive;
  }

  /** Watches a reply, if it is one that goes on. */
  watch(reply: Reply, sessionId: string): void {
    if (reply instanceof EventsReply) {
      let isOpen = true;
      void reply.events.ended.then(() => (isOpen = false));
      this.#add({ sessionId, wasChecked: false, isOpen: () => isOpen, close: () => reply.events.end() });
    } else if (reply instanceof UpgradeReply) {
      const { state } = reply;
      this.#add({
        sessionId,
        wasChecked: false,
        isOpen: () => state.socket?.raw.readyState === WebSocket.OPEN,
        close: () => state.socket?.close(CloseCode.Refused, "logged out"),
      });
    }
  }

  stop(): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#connections.clear();
  }

  #add(connection: Connection): void {
    this.#connections.add(connection);
    this.#schedule();
  }

  #schedule(): void {
    if (this.#connections.size === 0) return;
    this.#timer ??= setTimeout(async () => {
      await this.#check().catch((error) =>
        log.error("logins of open connections weren't checked", { error }),
      );
      this.#timer = undefined;
      this.#schedule();
    }, CHECK_MS);
    this.#timer.unref();
  }

  async #check(): Promise<void> {
    for (const connection of this.#connections) {
      if (connection.wasChecked && !connection.isOpen()) this.#connections.delete(connection);
      connection.wasChecked = true;
    }
    const connections = [...this.#connections];
    const ids = [...new Set(connections.map(({ sessionId }) => sessionId))];
    for (let start = 0; start < ids.length; start += MAX_PER_QUERY) {
      const some = ids.slice(start, start + MAX_PER_QUERY);
      const live = await this.#findLive(some);
      const ended = new Set(some.filter((id) => !live.has(id)));
      for (const connection of connections) if (ended.has(connection.sessionId)) connection.close();
    }
  }
}
