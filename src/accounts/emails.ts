import type { Mail } from "../mail/mailer.ts";

type Text = Omit<Mail, "to">;

/** What accounts send by email. An app can replace each, such as to translate it. */
export interface AccountEmails {
  /** For someone new, who sets a password with the link. */
  signUp(link: string): Text;
  /** For someone who signs up again, or has forgotten the password. */
  resetPassword(link: string): Text;
  /** Goes to the new address. */
  confirmEmail(link: string): Text;
  /** Goes to the old address. */
  emailChanged(newEmail: string): Text;
  passwordChanged(): Text;
}

export const createEmails = (site: string): AccountEmails => ({
  signUp: (link) => ({
    subject: `Finish signing up to ${site}`,
    text: `Open this link to choose a password:\n\n${link}\n\nIt works for one day. If you didn't sign up, ignore this email.`,
  }),
  resetPassword: (link) => ({
    subject: `Choose a new password for ${site}`,
    text: `You have an account at ${site}. Open this link to choose a new password:\n\n${link}\n\nIt works for one hour. If you didn't ask for it, ignore this email, and your password stays as it is.`,
  }),
  confirmEmail: (link) => ({
    subject: `Confirm your new email address for ${site}`,
    text: `Open this link to use this address for your account:\n\n${link}\n\nIt works for one hour. If you didn't ask for it, ignore this email.`,
  }),
  emailChanged: (newEmail) => ({
    subject: `Your email address at ${site} was changed`,
    text: `Your account now uses ${newEmail}. If that wasn't you, contact us right away.`,
  }),
  passwordChanged: () => ({
    subject: `Your password at ${site} was changed`,
    text: `If that wasn't you, choose a new password right away with "forgot password".`,
  }),
});
