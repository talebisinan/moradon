import { serve } from "moradon";

await serve(new URL("./app.ts", import.meta.url));
