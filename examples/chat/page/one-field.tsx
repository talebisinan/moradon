import type { FormEvent } from "react";

interface OneFieldProps {
  readonly label: string;
  readonly onSubmit: (value: string) => void;
}

/** A form with a single field. It's emptied when it's sent. */
export function OneField({ label, onSubmit }: OneFieldProps) {
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const value = String(new FormData(event.currentTarget).get("value")).trim();
    if (value) onSubmit(value);
    event.currentTarget.reset();
  };
  return (
    <form onSubmit={submit}>
      <input name="value" aria-label={label} placeholder={label} /> <button type="submit">{label}</button>
    </form>
  );
}
