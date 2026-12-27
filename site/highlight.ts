/** Colours code while the site is built, so that readers load no library for it. */
type Rule = readonly [name: string, pattern: RegExp];

const TYPESCRIPT: readonly Rule[] = [
  ["comment", /\/\/[^\n]*|\/\*[\s\S]*?\*\//y],
  ["string", /"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`/y],
  ["number", /\b\d[\d_]*(?:\.\d+)?\b/y],
  [
    "keyword",
    /(?<![.\w])(?:as|async|await|break|case|catch|class|const|continue|default|delete|else|export|extends|false|finally|for|from|function|if|implements|import|in|instanceof|interface|let|new|null|of|private|readonly|return|static|super|switch|this|throw|true|try|type|typeof|undefined|using|void|while)\b/y,
  ],
  ["name", /\b[A-Z]\w*/y],
  ["word", /[\w$]+/y],
];
const SQL: readonly Rule[] = [
  ["comment", /--[^\n]*/y],
  ["string", /'(?:''|[^'])*'/y],
  ["number", /\b\d+\b/y],
  ["keyword", /\b[A-Z]{2,}\b/y],
  ["word", /\w+/y],
];
const SHELL: readonly Rule[] = [
  ["comment", /(?<=^|\s)#[^\n]*/my],
  ["string", /"(?:\\.|[^"\\])*"|'[^']*'/y],
  ["word", /[\w./:@-]+/y],
];
const HTML: readonly Rule[] = [
  ["comment", /<!--[\s\S]*?-->/y],
  ["string", /"[^"]*"/y],
  ["keyword", /<\/?[\w!-]+|\/?>/y],
  ["word", /\w+/y],
];
const LANGUAGES: Readonly<Record<string, readonly Rule[]>> = {
  ts: TYPESCRIPT,
  tsx: TYPESCRIPT,
  js: TYPESCRIPT,
  json: TYPESCRIPT,
  sql: SQL,
  sh: SHELL,
  html: HTML,
};

const toHtml = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** Returns HTML. A language that isn't known stays without colours. */
export function highlight(code: string, language: string): string {
  const rules = LANGUAGES[language];
  if (!rules) return toHtml(code);
  let html = "";
  for (let at = 0; at < code.length; ) {
    let length = 1;
    let kind = "word";
    for (const [name, pattern] of rules) {
      pattern.lastIndex = at;
      const match = pattern.exec(code);
      if (!match || match[0] === "") continue;
      length = match[0].length;
      kind = name;
      break;
    }
    const text = toHtml(code.slice(at, at + length));
    html += kind === "word" ? text : `<span class="${kind}">${text}</span>`;
    at += length;
  }
  return html;
}
