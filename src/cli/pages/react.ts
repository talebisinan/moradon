import { addImport, allOf, replaceOnce } from "../edit.ts";
import type { PageKind } from "./page-kind.ts";

export const REACT: PageKind = {
  name: "react",
  title: "React",
  dependency: "react",
  accounts: {
    changes: [
      {
        path: "src/page/main.tsx",
        edit: allOf(
          addImport('import { WithAccounts } from "./accounts/with-accounts.tsx";'),
          replaceOnce(
            /^([ \t]*)root\.render\(<Page \/>\);$/m,
            (_, indent) =>
              `${indent}root.render(\n${indent}  <WithAccounts>\n${indent}    <Page />\n${indent}  </WithAccounts>,\n${indent});`,
          ),
        ),
        byHand: `Put this around your page, for people to sign up and log in:

  import { WithAccounts } from "./accounts/with-accounts.tsx";

  <WithAccounts>
    <Page />
  </WithAccounts>`,
      },
    ],
    next: "In the page, useUser() of src/page/accounts/with-accounts.tsx gives the same.",
  },
};
