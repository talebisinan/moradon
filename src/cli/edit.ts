/** Small changes to code that someone else may have changed too. */

/** Gives the text with the change, or nothing if the place for it isn't there. */
export type Edit = (text: string) => string | undefined;

/** Replaces what a pattern finds, if it finds exactly one thing. */
export const replaceOnce =
  (pattern: RegExp, replacement: (...groups: string[]) => string): Edit =>
  (text) => {
    const matches = [...text.matchAll(new RegExp(pattern, `${pattern.flags.replace("g", "")}g`))];
    const [match] = matches;
    if (!match || matches.length > 1) return undefined;
    const end = match.index + match[0].length;
    return text.slice(0, match.index) + replacement(...match) + text.slice(end);
  };

/** Does all edits, or nothing if there is no place for one of them. */
export const allOf =
  (...edits: readonly Edit[]): Edit =>
  (text) =>
    edits.reduce<string | undefined>((text, edit) => (text === undefined ? undefined : edit(text)), text);

/** Adds a line after the last import that stands at the top. */
export const addImport =
  (line: string): Edit =>
  (text) => {
    const imports = [...text.matchAll(/^import\s(?:[^"';]*?\sfrom\s*)?["'][^"'\n]+["'].*$/gm)];
    const last = imports.at(-1);
    if (!last) return undefined;
    const end = last.index + last[0].length;
    return `${text.slice(0, end)}\n${line}${text.slice(end)}`;
  };

/** Adds a parameter to a function that is declared by its name, and a line at the start of what it does. */
export const extendFunction =
  (name: string, parameter: string, line: string): Edit =>
  (text) => {
    const head = new RegExp(`^(?:export )?function ${name}\\(`, "m").exec(text);
    if (!head) return undefined;
    const open = head.index + head[0].length - 1;
    const close = closingOf(text, open);
    // A type for what it returns may be in between.
    const body = close === undefined ? null : /^\s*(?::\s*[\w.<>[\]]+\s*)?\{/.exec(text.slice(close + 1));
    if (close === undefined || !body) return undefined;
    const parameters = text
      .slice(open + 1, close)
      .trimEnd()
      .replace(/,$/, "");
    const bodyStart = close + 1 + body[0].length;
    const all = parameters.trim() === "" ? parameter : `${parameters}, ${parameter}`;
    return `${text.slice(0, open + 1)}${all})${body[0]}\n  ${line}${text.slice(bodyStart)}`;
  };

/** Finds the bracket that closes the one at an index, leaving out those in texts and comments. */
function closingOf(text: string, open: number): number | undefined {
  const tokens = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|[()]/g;
  tokens.lastIndex = open;
  let depth = 0;
  for (let token = tokens.exec(text); token; token = tokens.exec(text)) {
    if (token[0] === "(") depth++;
    if (token[0] === ")" && --depth === 0) return token.index;
  }
  return undefined;
}
