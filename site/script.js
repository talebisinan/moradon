const menu = document.querySelector(".menu");
const navigation = document.querySelector("#navigation");
menu.addEventListener("click", () => {
  menu.setAttribute("aria-expanded", String(navigation.classList.toggle("open")));
});

// Added here, since they do nothing without this script.
for (const code of document.querySelectorAll(".code")) {
  const copy = document.createElement("button");
  copy.type = "button";
  copy.className = "copy";
  copy.textContent = "Copy";
  code.prepend(copy);
}

document.addEventListener("click", async ({ target }) => {
  if (!target.matches?.(".copy")) return;
  try {
    await navigator.clipboard.writeText(target.parentElement.querySelector("code").textContent);
    target.textContent = "Copied";
  } catch {
    target.textContent = "Not copied";
  }
  setTimeout(() => {
    target.textContent = "Copy";
  }, 1500);
});

// The list of pages is long, so begin where the reader is.
const current = navigation.querySelector("[aria-current]");
if (current) navigation.scrollTop = current.offsetTop - navigation.clientHeight / 2;

/** Marks where the reader is in the list of what is on the page. */
const links = [...document.querySelectorAll("aside a")];
const headings = links.map((link) => document.getElementById(link.hash.slice(1)));
const mark = () => {
  const isAtEnd = innerHeight + scrollY >= document.body.scrollHeight - 2;
  const above = headings.findLastIndex((heading) => heading.getBoundingClientRect().top < 120);
  const at = isAtEnd ? headings.length - 1 : above;
  links.forEach((link, i) => {
    link.classList.toggle("here", i === at);
  });
};
if (links.length > 0) {
  addEventListener("scroll", mark, { passive: true });
  mark();
}

const MOST_RESULTS = 12;
const input = document.querySelector("#search");
const results = document.querySelector("#results");
let entries;

/** Loads the list once, when somebody first uses the search. */
const load = () => {
  entries ??= fetch("search.json").then((reply) => reply.json());
  return entries;
};

function addLine(link, text) {
  const line = document.createElement("small");
  line.textContent = text;
  link.append(line);
}

function lineOf({ href, title, page, text }, words) {
  const link = document.createElement("a");
  link.href = href;
  link.textContent = title;
  if (page !== title) addLine(link, page);
  const at = text.toLowerCase().indexOf(words[0]);
  if (at >= 0) addLine(link, `${at > 30 ? "…" : ""}${text.slice(Math.max(0, at - 30), at + 70)}…`);
  const line = document.createElement("li");
  line.append(link);
  return line;
}

async function search() {
  const words = input.value.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) {
    results.hidden = true;
    return;
  }
  const has = (text) => words.every((word) => text.toLowerCase().includes(word));
  /** The title of a page counts most, then a heading, then the text. */
  const rank = ({ title, page, text }) =>
    has(title)
      ? title === page
        ? 4
        : 3
      : has(`${title} ${page}`)
        ? 2
        : has(`${title} ${page} ${text}`)
          ? 1
          : 0;
  const found = (await load())
    .map((entry) => ({ entry, rank: rank(entry) }))
    .filter(({ rank }) => rank > 0)
    .sort((a, b) => b.rank - a.rank)
    .map(({ entry }) => entry);
  const nothing = document.createElement("p");
  nothing.textContent = "Nothing found.";
  results.replaceChildren(
    ...(found.length > 0 ? found.slice(0, MOST_RESULTS).map((entry) => lineOf(entry, words)) : [nothing]),
  );
  results.hidden = false;
}

input.addEventListener("focus", load);
input.addEventListener("input", search);
input.addEventListener("keydown", (event) => {
  if (event.key === "Enter") results.querySelector("a")?.click();
  if (event.key === "ArrowDown") {
    event.preventDefault();
    results.querySelector("a")?.focus();
  }
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") results.hidden = true;
  if (event.key === "/" && !event.target.closest("input")) {
    event.preventDefault();
    input.focus();
  }
});
document.addEventListener("click", ({ target }) => {
  if (!target.closest(".search")) results.hidden = true;
});
results.addEventListener("click", () => {
  results.hidden = true;
});
