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

const MOST_RESULTS = 12;
const input = document.querySelector("#search");
const results = document.querySelector("#results");
let entries;

/** Loads the list once, when somebody first uses the search. */
const load = () => {
  entries ??= fetch("search.json").then((reply) => reply.json());
  return entries;
};

function lineOf({ href, title, page }) {
  const link = document.createElement("a");
  link.href = href;
  link.textContent = title;
  if (page !== title) {
    const place = document.createElement("small");
    place.textContent = page;
    link.append(place);
  }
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
  const found = (await load()).filter(({ title, page }) => {
    const text = `${title} ${page}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
  // Those that have the words in the heading itself come first.
  const isDirect = ({ title }) => words.every((word) => title.toLowerCase().includes(word));
  found.sort((a, b) => isDirect(b) - isDirect(a));
  const nothing = document.createElement("p");
  nothing.textContent = "No heading has these words.";
  results.replaceChildren(...(found.length > 0 ? found.slice(0, MOST_RESULTS).map(lineOf) : [nothing]));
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
