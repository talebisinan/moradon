/** The socket that messages come and go through. */
import { App, type Channel } from "moradon";
import { z } from "zod";
import type { Chat, ChatMessage } from "./chat.ts";

/** The only room there is. */
export const LOBBY = "lobby";

const Say = z.object({ text: z.string().trim().min(1).max(500) });
const Said = z.object({ from: z.string(), text: z.string(), at: z.number() });

export const roomRoutes = (chat: Chat, messages: Channel<ChatMessage>) =>
  new App<{ name: string }>().ws("/", { receive: Say, send: Said }, (c) => ({
    async open(socket) {
      // Join before reading the history, so no message is missed. Some may arrive twice.
      socket.join(messages, LOBBY);
      for (const message of await chat.history()) socket.send(message);
    },
    message: (_, { text }) => chat.say(c.get("name"), text),
  }));
