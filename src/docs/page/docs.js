/** Shows the OpenAPI document next to this file, with a form to try each route. */

/** Makes an element. Text always stays text, whatever the document says. */
function make(tag, properties = {}, ...children) {
  const element = Object.assign(document.createElement(tag), properties);
  element.append(...children.filter((child) => child !== undefined));
  return element;
}

const spec = await (await fetch(new URL("openapi.json", import.meta.url))).json();

function resolve(schema = {}) {
  const name = /^#\/components\/schemas\/(.+)$/.exec(schema.$ref ?? "")?.[1];
  return name === undefined ? schema : (spec.components.schemas[name] ?? {});
}

/** Says in a few words what a value has to be. */
function typeOf(schema, depth = 0) {
  const { type, enum: values, const: only, anyOf, oneOf, items, format, properties } = resolve(schema);
  if (only !== undefined) return JSON.stringify(only);
  if (values) return values.map((value) => JSON.stringify(value)).join(" | ");
  const choices = anyOf ?? oneOf;
  if (choices && depth < 3) return choices.map((choice) => typeOf(choice, depth + 1)).join(" | ");
  if (type === "array" && depth < 3) return `list of ${typeOf(items, depth + 1)}`;
  if (type === undefined) return properties ? "object" : "any";
  return format ? `${type} (${format})` : String(type);
}

const LIMITS = {
  minLength: "at least $ characters",
  maxLength: "at most $ characters",
  minimum: "from $",
  maximum: "up to $",
  exclusiveMinimum: "more than $",
  exclusiveMaximum: "less than $",
  minItems: "at least $",
  maxItems: "at most $",
  pattern: "like $",
  default: "$ by default",
};

function limitsOf(schema) {
  const resolved = resolve(schema);
  return Object.entries(LIMITS)
    .filter(([name]) => resolved[name] !== undefined && Math.abs(resolved[name]) !== Number.MAX_SAFE_INTEGER)
    .map(([name, text]) =>
      text.replace("$", () =>
        typeof resolved[name] === "string" ? resolved[name] : JSON.stringify(resolved[name]),
      ),
    )
    .join(", ");
}

/** The fields of an object, and of those in it, a line each. */
function fieldsOf(schema, prefix = "", depth = 0) {
  const { properties = {}, required = [], items, type } = resolve(schema);
  if (type === "array" && depth < 4) return fieldsOf(items, `${prefix}[]`, depth + 1);
  return Object.entries(properties).flatMap(([name, field]) => {
    const path = prefix ? `${prefix}.${name}` : name;
    const row = { name: path, schema: field, isRequired: required.includes(name) };
    return [row, ...(depth < 4 ? fieldsOf(field, path, depth + 1) : [])];
  });
}

function tableOf(rows) {
  return make(
    "table",
    {},
    ...rows.map(({ name, schema, isRequired }) =>
      make(
        "tr",
        {},
        make(
          "td",
          {},
          make("code", {}, name),
          isRequired ? "" : make("span", { className: "quiet" }, " optional"),
        ),
        make("td", {}, typeOf(schema)),
        make(
          "td",
          { className: "quiet" },
          [resolve(schema).description, limitsOf(schema)].filter(Boolean).join(". "),
        ),
      ),
    ),
  );
}

/** Shows a schema as a table if it has fields, and otherwise in words. */
function show(schema) {
  const rows = fieldsOf(schema);
  const isList = resolve(schema).type === "array";
  const words = [typeOf(schema), resolve(schema).description].filter(Boolean).join(": ");
  if (rows.length === 0) return [make("p", {}, words)];
  return [isList ? make("p", { className: "quiet" }, "A list of:") : undefined, tableOf(rows)];
}

/** Makes up a value, to start from. */
function exampleOf(schema, depth = 0) {
  const {
    type,
    properties = {},
    required = [],
    items,
    enum: values,
    const: only,
    anyOf,
    oneOf,
    ...rest
  } = resolve(schema);
  if (rest.examples?.length > 0) return rest.examples[0];
  if (rest.default !== undefined) return rest.default;
  if (only !== undefined) return only;
  if (values) return values[0];
  if (anyOf ?? oneOf) return depth < 5 ? exampleOf((anyOf ?? oneOf)[0], depth + 1) : null;
  switch (Array.isArray(type) ? type[0] : type) {
    case "object":
      return Object.fromEntries(
        Object.entries(properties)
          .filter(([name]) => depth < 5 && (depth === 0 || required.includes(name)))
          .map(([name, field]) => [name, exampleOf(field, depth + 1)]),
      );
    case "array":
      return depth < 5 ? [exampleOf(items, depth + 1)] : [];
    case "string":
      return rest.format === "email" ? "someone@example.com" : "";
    case "number":
    case "integer":
      return rest.minimum > Number.MIN_SAFE_INTEGER ? rest.minimum : 0;
    case "boolean":
      return false;
    default:
      return null;
  }
}

/** Reads an answer for as long as it goes on, which for live updates is until the next try. */
async function readInto(output, response) {
  const lines = [`${response.status} ${response.statusText}`.trim()];
  const type = response.headers.get("content-type") ?? "";
  const write = (text) => {
    output.textContent = `${lines[0]}\n\n${text}`.trim();
  };
  if (!type.startsWith("text/event-stream")) {
    const text = await response.text();
    try {
      write(JSON.stringify(JSON.parse(text), undefined, 2));
    } catch {
      write(text);
    }
    return;
  }
  let text = "";
  write("waiting for updates");
  for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
    text = (text + chunk.replace(/^: ping\n\n/gm, "")).slice(-20_000);
    if (text) write(text);
  }
}

function formFor(method, path, { parameters = [], requestBody }) {
  const fields = parameters.map((parameter) => ({
    parameter,
    input: make("input", { required: parameter.required, placeholder: typeOf(parameter.schema) }),
  }));
  const schema = requestBody?.content["application/json"].schema;
  const body =
    schema &&
    make("textarea", { rows: 6, spellcheck: false, value: JSON.stringify(exampleOf(schema), undefined, 2) });
  const output = make("pre", { hidden: true });
  let abort = new AbortController();

  const send = async (event) => {
    event.preventDefault();
    abort.abort();
    abort = new AbortController();
    const query = new URLSearchParams();
    let target = spec.servers[0].url.replace(/\/$/, "") + path;
    for (const { parameter, input } of fields) {
      if (parameter.in === "path")
        target = target.replace(`{${parameter.name}}`, encodeURIComponent(input.value));
      else if (input.value !== "") query.set(parameter.name, input.value);
    }
    if (query.size > 0) target += `?${query}`;
    output.hidden = false;
    output.textContent = "…";
    const { signal } = abort;
    try {
      const init = body && { body: body.value, headers: { "content-type": "application/json" } };
      await readInto(output, await fetch(target, { method: method.toUpperCase(), signal, ...init }));
    } catch (error) {
      if (!signal.aborted) output.textContent = String(error);
    }
  };

  return make(
    "form",
    { onsubmit: send },
    ...fields.map(({ parameter, input }) => make("label", {}, parameter.name, input)),
    body && make("label", {}, "Body", body),
    make("button", {}, "Send"),
    output,
  );
}

function describe(path, method, operation) {
  const {
    summary = "",
    description,
    parameters = [],
    requestBody,
    responses,
    "x-websocket": socket,
  } = operation;
  const { schema } = requestBody?.content["application/json"] ?? {};
  const contents = () => [
    description && make("p", {}, description),
    ...(parameters.length > 0
      ? [
          make("h3", {}, "Parameters"),
          tableOf(parameters.map(({ name, schema, required }) => ({ name, schema, isRequired: required }))),
        ]
      : []),
    ...(schema ? [make("h3", {}, "Body"), ...show(schema)] : []),
    ...(socket
      ? [
          make("h3", {}, "It receives"),
          ...show(socket.receive),
          make("h3", {}, "It sends"),
          ...show(socket.send),
        ]
      : []),
    ...Object.entries(responses)
      .filter(([status]) => status !== "default")
      .flatMap(([status, { description, content }]) => [
        make("h3", {}, `${status}: ${description}`),
        ...(content && Number.parseInt(status, 10) < 400 ? show(content["application/json"].schema) : []),
      ]),
    ...(socket ? [] : [make("h3", {}, "Try it"), formFor(method, path, operation)]),
  ];
  const body = make("div", { className: "body" });
  const details = make(
    "details",
    { id: operation.operationId },
    make(
      "summary",
      {},
      make("span", { className: "method" }, socket ? "SOCKET" : method.toUpperCase()),
      make("code", {}, path),
      make("span", { className: "quiet" }, summary),
    ),
    body,
  );
  // An API may have hundreds of routes, so each is only filled in once it is opened.
  details.addEventListener("toggle", () => {
    if (!body.hasChildNodes()) body.append(...contents().filter((child) => child));
  });
  return details;
}

const main = document.querySelector("main");
main.append(make("h1", {}, spec.info.title));
if (spec.info.description) main.append(make("p", {}, spec.info.description));
main.append(
  make("p", {}, make("a", { href: new URL("openapi.json", import.meta.url).href }, "OpenAPI document")),
);

const operations = Object.entries(spec.paths).flatMap(([path, methods]) =>
  Object.entries(methods).map(([method, operation]) => ({ path, method, operation })),
);
for (const [tag, group] of Map.groupBy(operations, ({ operation }) => operation.tags[0])) {
  const parts = group.map(({ path, method, operation }) => describe(path, method, operation));
  main.append(make("section", {}, make("h2", {}, tag), ...parts));
}
const linked = document.getElementById(location.hash.slice(1));
if (linked) {
  linked.open = true;
  linked.scrollIntoView();
}
