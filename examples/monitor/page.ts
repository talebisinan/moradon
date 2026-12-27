/** Shows the sites, and changes a line whenever its site was checked. */
import { client, http } from "moradon/client";
import type { MonitorApp } from "./create-app.ts";
import type { Check } from "./monitor.ts";

const api = client<MonitorApp>(http(location.origin));
const lines = new Map<string, HTMLLIElement>();

function show(url: string, last: Pick<Check, "isUp" | "milliseconds"> | null): void {
  let line = lines.get(url);
  if (!line) {
    line = document.createElement("li");
    lines.set(url, line);
    document.querySelector("#sites")!.append(line);
  }
  line.textContent = `${url}: ${last ? (last.isUp ? `up, ${last.milliseconds} ms` : "down") : "not checked yet"}`;
}

// EventSource connects again by itself. Loading the list each time gets what was missed in between.
const events = new EventSource("/api/live");
events.onopen = async () => {
  const answer = await api.get("/api/sites");
  if (answer.ok) for (const { url, last } of answer.body) show(url, last);
};
events.onmessage = ({ data }) => {
  const check: Check = JSON.parse(data);
  show(check.url, check);
};
