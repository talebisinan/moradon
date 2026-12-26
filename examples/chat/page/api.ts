import { client, http } from "moradon/client";
import type { ChatApp } from "../create-app.ts";

export const api = client<ChatApp>(http(location.origin));
