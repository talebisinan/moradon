import { type FormEvent, type ReactNode, useState } from "react";

interface FieldsProps {
  readonly button: string;
  readonly children: ReactNode;
  /** Gives what went wrong, or nothing. */
  readonly onSubmit: (values: Record<string, string>) => Promise<string | undefined>;
}

/** A form that says what went wrong, and can't be sent twice at once. */
export function Fields({ button, children, onSubmit }: FieldsProps) {
  const [problem, setProblem] = useState<string>();
  const [isBusy, setBusy] = useState(false);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    setBusy(true);
    try {
      const values = Object.fromEntries(new FormData(form)) as Record<string, string>;
      const problem = await onSubmit(values);
      setProblem(problem);
      if (problem === undefined) form.reset();
    } catch {
      setProblem("The server can't be reached. Try again later.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="tall" onSubmit={submit}>
      {children}
      {problem && <p role="alert">{problem}</p>}
      <button type="submit" disabled={isBusy}>
        {button}
      </button>
    </form>
  );
}

export const EmailField = ({ label = "Email address" }: { readonly label?: string }) => (
  <label>
    {label}
    <input name="email" type="email" autoComplete="username" required />
  </label>
);

/** The password that someone has. */
export const PasswordField = () => (
  <label>
    Password
    <input name="password" type="password" autoComplete="current-password" required />
  </label>
);

export const NewPasswordField = () => (
  <label>
    New password, such as a few random words
    <input name="newPassword" type="password" autoComplete="new-password" minLength={15} required />
  </label>
);
