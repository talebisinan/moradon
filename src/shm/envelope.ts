import { ByteReader, ByteWriter, FormatError } from "shm-transport";
import { METHODS, type Method } from "../app.ts";

/** Changes whenever the format does, so that programs of different versions refuse each other. */
const VERSION = 1;

const Body = { None: 0, Text: 1, Bytes: 2 } as const;

export type MessageBody = string | Uint8Array | null;
type HeaderEntries = Iterable<readonly [name: string, value: string]>;

export interface RequestMessage {
  readonly method: Method;
  /** With the query, if there is one. */
  readonly target: string;
  readonly headers: HeaderEntries;
  readonly body: MessageBody;
}

export interface ResponseMessage {
  readonly status: number;
  readonly headers: HeaderEntries;
  readonly body: MessageBody;
}

// One of each is enough, since a message is written or read in one go. Reading copies what it gives.
const writer = new ByteWriter();
const reader = new ByteReader();

/** Gives bytes that are only valid until the next message is written. */
export function writeRequest(request: RequestMessage): Uint8Array {
  writer.reset();
  writer.u8(VERSION);
  writer.u8(METHODS.indexOf(request.method));
  writer.text(request.target);
  writeRest(request.headers, request.body);
  return writer.written();
}

export function readRequest(bytes: Uint8Array): RequestMessage & { readonly headers: [string, string][] } {
  reader.reset(bytes);
  const version = reader.u8();
  if (version !== VERSION) throw new FormatError(`version ${version} of the format, not ${VERSION}`);
  const method = METHODS[reader.u8()];
  if (!method) throw new FormatError("an unknown method");
  const target = reader.text();
  if (!target.startsWith("/")) throw new FormatError('a path that doesn\'t start with "/"');
  return { method, target, headers: readHeaders(), body: readBody() };
}

/** Gives bytes that are only valid until the next message is written. */
export function writeResponse(response: ResponseMessage): Uint8Array {
  writer.reset();
  writer.u16(response.status);
  writeRest(response.headers, response.body);
  return writer.written();
}

/** What stands in place of the status when the server is stopping, and hasn't looked at the request. */
const TURNED_AWAY = 0;

/** Has the client send its request to another server. */
export function writeTurnedAway(): Uint8Array {
  writer.reset();
  writer.u16(TURNED_AWAY);
  return writer.written();
}

/** Gives nothing if the server has turned the request away. */
export function readResponse(
  bytes: Uint8Array,
): (ResponseMessage & { readonly headers: [string, string][] }) | undefined {
  if (bytes.length === 2 && bytes[0] === TURNED_AWAY && bytes[1] === TURNED_AWAY) return undefined;
  reader.reset(bytes);
  return { status: reader.u16(), headers: readHeaders(), body: readBody() };
}

function writeRest(headers: HeaderEntries, body: MessageBody): void {
  const entries = Array.isArray(headers) ? headers : [...headers];
  writer.u16(entries.length);
  for (const [name, value] of entries) {
    writer.text(name);
    writer.text(value);
  }
  if (body === null) {
    writer.u8(Body.None);
  } else if (typeof body === "string") {
    writer.u8(Body.Text);
    writer.text(body);
  } else {
    writer.u8(Body.Bytes);
    writer.bytes(body);
  }
}

function readHeaders(): [string, string][] {
  const headers: [string, string][] = [];
  for (let left = reader.u16(); left > 0; left--) headers.push([reader.text(), reader.text()]);
  return headers;
}

function readBody(): MessageBody {
  const body = readBodyValue(reader.u8());
  reader.end();
  return body;
}

function readBodyValue(kind: number): MessageBody {
  switch (kind) {
    case Body.None:
      return null;
    case Body.Text:
      return reader.text();
    case Body.Bytes:
      return reader.bytes();
    default:
      throw new FormatError("an unknown kind of body");
  }
}
