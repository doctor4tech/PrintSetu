import { createPrintSetuServer, AGENT_VERSION } from "./server.js";

const host = process.env.PRINTSETU_HOST || "127.0.0.1";
const port = Number(process.env.PRINTSETU_PORT || 4780);
const instance = createPrintSetuServer();

instance.server.listen(port, host, () => {
  console.log(`PrintSetu Agent v${AGENT_VERSION} listening on http://${host}:${port}`);
  console.log(`  Customer Portal: http://${host}:${port}/`);
  console.log(`  Admin Portal:    http://${host}:${port}/admin`);
  console.log(`  Mode:            ${instance.cloudSync.isConfigured() ? "hybrid" : "local-only (offline ready)"}`);
  console.log(`  Data directory:  ${instance.dataDir}`);
});

const shutdown = async () => {
  console.log("\nShutting down PrintSetu Agent cleanly...");
  await instance.close();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
