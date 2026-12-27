import { serve } from "../../src/index.ts";

const processes = Number(process.argv[2] ?? 2);
const server = await serve(new URL("./cluster-app.ts", import.meta.url), {
  port: 0,
  processes,
  stopSeconds: Number(process.env.TEST_STOP_SECONDS ?? 10),
});
console.log(JSON.stringify({ url: server.url.href, processes: server.processes }));
