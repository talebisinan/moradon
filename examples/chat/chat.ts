/** The chat itself. Nothing here knows about requests, sockets or pages. */
export interface ChatMessage {
  readonly from: string;
  readonly text: string;
  /** In milliseconds since 1970. */
  readonly at: number;
}

export interface MessageRepository {
  add(message: ChatMessage): Promise<void>;
  /** Gives the last messages, the oldest first. */
  latest(count: number): Promise<ChatMessage[]>;
}

const HISTORY = 50;

export class Chat {
  readonly #messages: MessageRepository;
  readonly #onMessage: (message: ChatMessage) => void;

  /** Calls the listener for each message that someone says here, once it is kept. */
  constructor(messages: MessageRepository, onMessage: (message: ChatMessage) => void) {
    this.#messages = messages;
    this.#onMessage = onMessage;
  }

  async say(from: string, text: string): Promise<void> {
    const message = { from, text, at: Date.now() };
    await this.#messages.add(message);
    this.#onMessage(message);
  }

  history(): Promise<ChatMessage[]> {
    return this.#messages.latest(HISTORY);
  }
}
