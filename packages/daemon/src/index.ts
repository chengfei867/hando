import { createDaemonServer } from "./server.js";

const host = process.env.HANDO_HOST ?? "127.0.0.1";
const port = Number(process.env.HANDO_PORT ?? "4310");
const workspaceRoot = process.env.HANDO_WORKSPACE ?? process.cwd();

const server = createDaemonServer({ host, port, workspaceRoot });

server.listen(port, host, () => {
  console.log(`[hando-daemon] listening on http://${host}:${port}`);
  console.log(`[hando-daemon] workspace root: ${workspaceRoot}`);
});
