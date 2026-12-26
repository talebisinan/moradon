/** The pages that links in emails open. */
import { useState } from "react";
import { api, problemOf } from "../api.ts";
import { Fields, NewPasswordField } from "./fields.tsx";

/** What comes after the `#`, which browsers don't send to the server by themselves. */
const token = location.hash.slice(1);

/** Goes to the start, without the used link in the history. */
const goHome = () => location.replace("/");

export function SetPassword() {
  const save = async ({ newPassword = "" }) => {
    const answer = await api.post("/api/account/set-password", { json: { token, newPassword } });
    if (answer.ok) goHome();
    return problemOf(answer);
  };
  return (
    <>
      <h2>Choose a password</h2>
      <Fields button="Save" onSubmit={save}>
        <NewPasswordField />
      </Fields>
      <a href="/">Get another link</a>
    </>
  );
}

export function ConfirmEmail() {
  const [isDone, setDone] = useState(false);
  // With a button, since programs that check emails for viruses open links too.
  const confirm = async () => {
    const answer = await api.post("/api/account/confirm-email", { json: { token } });
    setDone(answer.ok);
    return problemOf(answer);
  };
  return (
    <>
      <h2>Confirm your email address</h2>
      {isDone ? (
        <p>Your account uses this address now.</p>
      ) : (
        <Fields button="Confirm" onSubmit={confirm}>
          {null}
        </Fields>
      )}
      <a href="/">Go to the start</a>
    </>
  );
}
