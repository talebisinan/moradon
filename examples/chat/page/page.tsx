import { useEffect, useState } from "react";
import { api } from "./api.ts";
import { OneField } from "./one-field.tsx";
import { Room } from "./room.tsx";

/** Shows the room to those who are logged in, and the login to everyone else. */
export function Page() {
  /** Undefined until the server has answered, and null for someone who isn't logged in. */
  const [name, setName] = useState<string | null>();

  const load = async () => {
    const { ok, body } = await api.get("/api/me");
    setName(ok ? (body?.name ?? null) : null);
  };
  useEffect(() => void load(), []);

  const logIn = async (name: string) => {
    await api.post("/api/login", { json: { name } });
    await load();
  };

  if (name === undefined) return null;
  return name === null ? <OneField label="Log in" onSubmit={logIn} /> : <Room name={name} />;
}
