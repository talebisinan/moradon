import { OneField } from "./one-field.tsx";
import { keyOf, useChat } from "./use-chat.ts";

export function Room({ name }: { name: string }) {
  const { messages, say } = useChat();
  return (
    <>
      <h1>Hello, {name}</h1>
      <ul>
        {messages.map((message) => (
          <li key={keyOf(message)}>
            <b>{message.from}</b> {message.text}
          </li>
        ))}
      </ul>
      <OneField label="Say" onSubmit={say} />
    </>
  );
}
