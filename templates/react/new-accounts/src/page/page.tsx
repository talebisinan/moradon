import type { User } from "moradon";
import { useCallback, useEffect, useState } from "react";
import { Account } from "./accounts/account.tsx";
import { ConfirmEmail, SetPassword } from "./accounts/links.tsx";
import { SignIn } from "./accounts/sign-in.tsx";
import { api } from "./api.ts";
import { NotesView } from "./notes.tsx";

export function Page() {
  if (location.pathname === "/set-password") return <SetPassword />;
  if (location.pathname === "/confirm-email") return <ConfirmEmail />;
  return <Home />;
}

function Home() {
  /** Nothing until the server has answered, and null if nobody is logged in. */
  const [user, setUser] = useState<User | null>();
  const [isInAccount, setInAccount] = useState(false);

  const load = useCallback(async () => {
    const answer = await api.get("/api/account");
    setUser(answer.ok ? answer.body : null);
  }, []);
  useEffect(() => void load(), [load]);

  const logOut = async () => {
    await api.post("/api/account/logout");
    setInAccount(false);
    await load();
  };

  if (user === undefined) return null;
  return (
    <>
      <header>
        <h1>my-app</h1>
        {user && (
          <span>
            <button type="button" onClick={() => setInAccount(!isInAccount)}>
              {isInAccount ? "Notes" : "Account"}
            </button>{" "}
            <button type="button" onClick={logOut}>
              Log out
            </button>
          </span>
        )}
      </header>
      {!user && <SignIn onLogin={load} />}
      {user && (isInAccount ? <Account user={user} /> : <NotesView onLoggedOut={load} />)}
    </>
  );
}
