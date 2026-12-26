import type { User } from "moradon";
import { createContext, type ReactNode, useCallback, useContext, useEffect, useState } from "react";
import { api } from "../api.ts";
import { Account } from "./account.tsx";
import { ConfirmEmail, SetPassword } from "./links.tsx";
import { SignIn } from "./sign-in.tsx";
import "./accounts.css";

const CurrentUser = createContext<User | null>(null);

/** Gives who is logged in, or null, in everything within `WithAccounts`. */
export const useUser = () => useContext(CurrentUser);

/** Puts a line above the page to log in and out, and shows the pages that links in emails open. */
export function WithAccounts({ children }: { readonly children: ReactNode }) {
  if (location.pathname === "/set-password") return <SetPassword />;
  if (location.pathname === "/confirm-email") return <ConfirmEmail />;
  return <WithUser>{children}</WithUser>;
}

function WithUser({ children }: { readonly children: ReactNode }) {
  /** Nothing until the server has answered, and null if nobody is logged in. */
  const [user, setUser] = useState<User | null>();
  /** Whether the forms for the account are there instead of the page. */
  const [isOpen, setOpen] = useState(false);

  const load = useCallback(async () => {
    const answer = await api.get("/api/account");
    setUser(answer.ok ? answer.body : null);
  }, []);
  useEffect(() => void load(), [load]);

  const logIn = async () => {
    await load();
    setOpen(false);
  };
  const logOut = async () => {
    await api.post("/api/account/logout");
    await logIn();
  };

  if (user === undefined) return null;
  return (
    <CurrentUser value={user}>
      <nav className="account">
        {user && <span>{user.email}</span>}
        <button type="button" onClick={() => setOpen(!isOpen)}>
          {isOpen ? "Back" : user ? "Account" : "Log in"}
        </button>
        {user && (
          <button type="button" onClick={logOut}>
            Log out
          </button>
        )}
      </nav>
      {!isOpen && children}
      {isOpen && (user ? <Account user={user} /> : <SignIn onLogin={logIn} />)}
    </CurrentUser>
  );
}
