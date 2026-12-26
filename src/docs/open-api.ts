import type { RouteDocs, Schema, Schemas } from "../schema.ts";
import type { SocketOptions } from "../socket.ts";

export interface DocsInfo {
  /** What the API is called. */
  readonly title: string;
  readonly description?: string;
  /** The version of the API, `1` by default. */
  readonly version?: string;
}

export interface DescribedRoute {
  readonly method: string;
  readonly path: string;
  readonly schemas: Schemas;
  readonly docs: RouteDocs | false;
  readonly socket: SocketOptions | undefined;
}

type JsonSchema = Record<string, unknown>;

const PARAMETER = /^:(.+)$/;
const ERROR = { type: "object", properties: { error: { type: "string" } }, required: ["error"] };
const INVALID = {
  type: "object",
  properties: {
    error: { type: "string" },
    issues: {
      type: "array",
      items: { type: "object", properties: { path: { type: "string" }, message: { type: "string" } } },
    },
  },
  required: ["error"],
};

/** Describes routes as a document of https://spec.openapis.org/oas/v3.1.1. */
export function toOpenApi(info: DocsInfo, routes: readonly DescribedRoute[], server: string) {
  const { title, description, version = "1" } = info;
  const schemas = new SchemaCollection();
  const paths: Record<string, Record<string, unknown>> = {};
  for (const route of routes) {
    if (route.docs === false) continue;
    const path = route.path
      .split("/")
      .map((segment) => segment.replace(PARAMETER, "{$1}").replace(/^\*$/, "{path}"))
      .join("/");
    paths[path] ??= {};
    // Of several routes that match the same requests, the first answers.
    paths[path][route.method.toLowerCase()] ??= describe(route, route.docs, schemas);
  }
  return {
    openapi: "3.1.1",
    info: { title, version, ...(description !== undefined && { description }) },
    servers: [{ url: server }],
    paths,
    components: { schemas: schemas.definitions },
  };
}

function describe({ method, path, schemas, socket }: DescribedRoute, docs: RouteDocs, all: SchemaCollection) {
  const { summary, description, tag = tagOf(path), replies } = docs;
  const jsonInput = schemas.json && all.add(schemas.json, "input");
  const hasInputs = Object.values(schemas).some((schema) => schema !== undefined);
  return {
    // Generators make the names of functions from this.
    operationId: `${method.toLowerCase()}${path.replace(/[^a-z\d]+(\w?)/gi, (_, next: string) => next.toUpperCase())}`,
    tags: [tag],
    ...(summary !== undefined && { summary }),
    ...(description !== undefined && { description }),
    parameters: [...pathParameters(path, schemas.param, all), ...queryParameters(schemas.query, all)],
    ...(jsonInput && {
      requestBody: { required: true, content: { "application/json": { schema: jsonInput } } },
    }),
    responses: {
      ...(socket
        ? { 101: { description: "A WebSocket, whose messages are JSON" } }
        : describeReplies(replies, all)),
      ...(hasInputs && !replies?.[400] && { 400: { description: "The input is invalid", ...json(INVALID) } }),
      default: { description: "An error", ...json(ERROR) },
    },
    // OpenAPI has no sockets, but allows additions with such names.
    ...(socket && {
      "x-websocket": {
        receive: socket.receive ? all.add(socket.receive, "input") : {},
        send: socket.send ? all.add(socket.send, "output") : {},
      },
    }),
  };
}

const json = (schema: JsonSchema) => ({ content: { "application/json": { schema } } });

function describeReplies(replies: RouteDocs["replies"] = {}, all: SchemaCollection) {
  const entries = Object.entries(replies).map(([status, reply]) => {
    if (typeof reply === "string") return [status, { description: reply }];
    return [
      status,
      { description: Number(status) < 300 ? "Success" : "An error", ...json(all.add(reply, "output")) },
    ];
  });
  if (!entries.some(([status]) => Number(status) < 400)) entries.unshift(["2XX", { description: "Success" }]);
  return Object.fromEntries(entries);
}

/** The first part of the path that says something, such as `notes` for `/api/notes/:id`. */
function tagOf(path: string): string {
  return path.split("/").find((part) => /^[^:*]/.test(part) && part !== "api") ?? "other";
}

function pathParameters(path: string, schema: Schema | undefined, all: SchemaCollection) {
  const properties = schema ? propertiesOf(all.add(schema, "input"), all) : {};
  return path.split("/").flatMap((segment) => {
    const name = segment === "*" ? "path" : PARAMETER.exec(segment)?.[1];
    if (name === undefined) return [];
    return [{ name, in: "path", required: true, schema: properties[name] ?? { type: "string" } }];
  });
}

function queryParameters(schema: Schema | undefined, all: SchemaCollection) {
  if (!schema) return [];
  const described = all.add(schema, "input");
  const { required = [] } = all.resolve(described) as { required?: string[] };
  return Object.entries(propertiesOf(described, all)).map(([name, schema]) => ({
    name,
    in: "query",
    required: required.includes(name),
    schema,
  }));
}

const propertiesOf = (schema: JsonSchema, all: SchemaCollection) =>
  (all.resolve(schema).properties ?? {}) as Record<string, JsonSchema>;

/** The schemas of a document. Those that refer to themselves or have parts with names get names of their own. */
class SchemaCollection {
  readonly definitions: Record<string, JsonSchema> = {};
  readonly #known = new Map<Schema, Partial<Record<"input" | "output", JsonSchema>>>();

  add(schema: Schema, side: "input" | "output"): JsonSchema {
    const known = this.#known.get(schema) ?? {};
    this.#known.set(schema, known);
    known[side] ??= this.#convert(schema, side);
    return known[side];
  }

  /** Gives what a schema refers to, if that is all that it does. */
  resolve(schema: JsonSchema): JsonSchema {
    const name = /^#\/components\/schemas\/(.+)$/.exec(String(schema.$ref))?.[1];
    return name === undefined ? schema : this.definitions[name]!;
  }

  #convert(schema: Schema, side: "input" | "output"): JsonSchema {
    const { $schema: _, $defs = {}, ...root } = describeSchema(schema, side);
    if (!JSON.stringify([root, $defs]).includes('"$ref":"#')) return root;
    // In the document, a # stands for all of it rather than for the schema.
    const name = `Schema${Object.keys(this.definitions).length + 1}`;
    const rename = (reference: string) =>
      reference === "#"
        ? `#/components/schemas/${name}`
        : reference.replace(
            /^#\/\$defs\/(.+)$/,
            (_, part: string) => `#/components/schemas/${name}.${clean(part)}`,
          );
    const renameAll = (value: unknown): unknown => {
      if (Array.isArray(value)) return value.map(renameAll);
      if (typeof value !== "object" || value === null) return value;
      return Object.fromEntries(
        Object.entries(value).map(([key, part]) => [
          key,
          key === "$ref" && typeof part === "string" ? rename(part) : renameAll(part),
        ]),
      );
    };
    this.definitions[name] = renameAll(root) as JsonSchema;
    for (const [part, definition] of Object.entries($defs as Record<string, unknown>)) {
      this.definitions[`${name}.${clean(part)}`] = renameAll(definition) as JsonSchema;
    }
    return { $ref: `#/components/schemas/${name}` };
  }
}

/** The names of definitions may only have these letters. */
const clean = (name: string) => name.replace(/[^\w.-]/g, "_");

function describeSchema(schema: Schema, side: "input" | "output"): JsonSchema {
  const { jsonSchema, vendor } = schema["~standard"];
  if (!jsonSchema) return { description: `A schema of ${vendor}, which doesn't describe itself` };
  try {
    return jsonSchema[side]({ target: "draft-2020-12" });
  } catch (error) {
    // Such as for a date, which JSON doesn't have.
    return { description: `This can't be described: ${(error as Error).message}` };
  }
}
