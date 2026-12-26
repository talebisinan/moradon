import { useEffect, useRef, useState } from "react";
import type { ChatMessage } from "../chat.ts";
import { api } from "./api.ts";

const connect = () => api.ws("/api/chat");

export const keyOf = ({ at, from, text }: ChatMessage) => `${at} ${from} ${text}`;

/** Adds a message in order of time, unless it's there already. */
function insert(messages: readonly ChatMessage[], message: ChatMessage): readonly ChatMessage[] {
  if (messages.some((other) => keyOf(other) === keyOf(message))) return messages;
  return [...messages, message].sort((a, b) => a.at - b.at);
}

/** Stays connected to the room for as long as the component is shown. */
export function useChat() {
  const [messages, setMessages] = useState<readonly ChatMessage[]>([]);
  const socket = useRef<ReturnType<typeof connect>>(undefined);

  useEffect(() => {
    const chat = connect();
    socket.current = chat;
    // The server sends the history each time this connects, so start from nothing.
    chat.on("open", () => setMessages([]));
    chat.on("message", (message) => setMessages((messages) => insert(messages, message)));
    return () => chat.close();
  }, []);

  return { messages, say: (text: string) => socket.current?.send({ text }) };
}
