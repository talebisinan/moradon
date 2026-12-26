import type { Device, User } from "moradon";
import { useEffect, useState } from "react";
import { api, problemOf } from "../api.ts";
import { EmailField, Fields, NewPasswordField, PasswordField } from "./fields.tsx";

type ListedDevice = Device & { readonly isThisOne: boolean };

/** Where the user is logged in, and ways to change the account. */
export function Account({ user }: { readonly user: User }) {
  const [devices, setDevices] = useState<readonly ListedDevice[]>([]);
  const [news, setNews] = useState<string>();

  const load = async () => {
    const answer = await api.get("/api/account/devices");
    if (answer.ok) setDevices(answer.body);
  };
  useEffect(() => void load(), []);

  const signOut = async (id: string) => {
    await api.delete("/api/account/devices/:id", { param: { id } });
    await load();
  };
  const signOutOthers = async () => {
    await api.post("/api/account/sign-out-others");
    await load();
  };

  const changePassword = async ({ password = "", newPassword = "" }) => {
    const answer = await api.post("/api/account/password", { json: { password, newPassword } });
    if (answer.ok) {
      setNews("Your password is changed, and your other devices are signed out.");
      await load();
    }
    return problemOf(answer);
  };
  const changeEmail = async ({ email = "", password = "" }) => {
    const answer = await api.post("/api/account/email", { json: { email, password } });
    if (answer.ok) setNews(`Open the link in the email to ${email} to use that address.`);
    return problemOf(answer);
  };

  return (
    <>
      <h2>Your devices</h2>
      <ul>
        {devices.map(({ id, name, ip, lastSeenAt, isThisOne }) => (
          <li key={id}>
            <span>
              {name}
              {isThisOne && " (this one)"}
              <br />
              <small>
                {ip} on {new Date(lastSeenAt).toLocaleString()}
              </small>
            </span>
            {!isThisOne && (
              <button type="button" onClick={() => signOut(id)}>
                Sign out
              </button>
            )}
          </li>
        ))}
      </ul>
      {devices.length > 1 && (
        <button type="button" onClick={signOutOthers}>
          Sign out all others
        </button>
      )}
      {news && <p role="status">{news}</p>}
      <h2>Change your password</h2>
      <Fields button="Change password" onSubmit={changePassword}>
        <PasswordField />
        <NewPasswordField />
      </Fields>
      <h2>Change your email address</h2>
      <p>It is {user.email} now.</p>
      <Fields button="Change email address" onSubmit={changeEmail}>
        <EmailField label="New email address" />
        <PasswordField />
      </Fields>
    </>
  );
}
