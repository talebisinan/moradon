/** Puts the parts together. Tests call this with a database of their own. */
import { App, Channel, type Database, rateLimit, SqlSessions, session } from "moradon";
import { Chat, type ChatMessage } from "./chat.ts";
import { loginRoutes, requireLogin, type Visitor } from "./login.ts";
import page from "./page/index.html";
import { LOBBY, roomRoutes } from "./room.ts";
import { SqlMessages } from "./sql-messages.ts";

export function createApp(database: Database) {
  const messages = new Channel<ChatMessage>("messages");
  const chat = new Chat(new SqlMessages(database), (message) => messages.publish(LOBBY, message));

  return new App()
    .page("/", page)
    .with(database)
    .use(rateLimit({ name: "all", limit: 300, windowSeconds: 60 }))
    .use(session<Visitor>({ store: new SqlSessions(database) }))
    .route("/api", loginRoutes)
    .use(requireLogin)
    .route("/api/chat", roomRoutes(chat, messages));
}

export type ChatApp = ReturnType<typeof createApp>;
