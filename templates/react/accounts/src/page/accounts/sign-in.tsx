import { useState } from "react";
import { api, problemOf } from "../api.ts";
import { EmailField, Fields, PasswordField } from "./fields.tsx";

const TITLES = { login: "Log in", signUp: "Sign up", forgotPassword: "Forgot your password?" };
type View = keyof typeof TITLES;

/** For those who aren't logged in. */
export function SignIn({ onLogin }: { readonly onLogin: () => void }) {
  const [view, setView] = useState<View>("login");
  const [sentTo, setSentTo] = useState<string>();

  if (sentTo !== undefined) {
    return (
      <>
        <h2>Look at your emails</h2>
        <p>If {sentTo} is right, there is an email with a link to choose a password.</p>
        <button type="button" onClick={() => setSentTo(undefined)}>
          Back
        </button>
      </>
    );
  }

  const login = async ({ email = "", password = "" }) => {
    const answer = await api.post("/api/account/login", { json: { email, password } });
    if (answer.ok) onLogin();
    return problemOf(answer);
  };

  const askForLink = async ({ email = "" }) => {
    const path = view === "signUp" ? "/api/account/sign-up" : "/api/account/forgot-password";
    const answer = await api.post(path, { json: { email } });
    if (answer.ok) setSentTo(email);
    return problemOf(answer);
  };

  return (
    <>
      <h2>{TITLES[view]}</h2>
      {view === "login" ? (
        <Fields key={view} button="Log in" onSubmit={login}>
          <EmailField />
          <PasswordField />
        </Fields>
      ) : (
        <Fields key={view} button="Send me a link" onSubmit={askForLink}>
          <EmailField />
        </Fields>
      )}
      <nav>
        {(Object.keys(TITLES) as View[])
          .filter((other) => other !== view)
          .map((other) => (
            <button key={other} type="button" onClick={() => setView(other)}>
              {TITLES[other]}
            </button>
          ))}
      </nav>
    </>
  );
}
