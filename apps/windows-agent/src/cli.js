import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createPrintSetuServer, AGENT_VERSION } from "./server.js";
import { createCloudPrintAgent } from "./cloud-agent.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const cfgCandidates = [
  resolve(__dirname, "../config.json"),
  resolve(process.cwd(), "config.json"),
  process.env.PRINTSETU_DATA_DIR ? join(process.env.PRINTSETU_DATA_DIR, "config.json") : "",
].filter(Boolean);

let fileCfg = {};
for (const p of cfgCandidates) {
  if (existsSync(p)) {
    try {
      fileCfg = JSON.parse(readFileSync(p, "utf8").replace(/^\uFEFF/, ""));
      console.log(`Loaded config from ${p}`);
      break;
    } catch (e) {
      console.error(`Failed to parse ${p}:`, e.message);
    }
  }
}

const supabaseUrl = process.env.PRINTSETU_SUPABASE_URL || fileCfg.supabaseUrl || "";
const anonKey = process.env.PRINTSETU_SUPABASE_ANON_KEY || fileCfg.anonKey || "";
const agentKey = process.env.PRINTSETU_AGENT_KEY || fileCfg.agentKey || "";
const cloudMode = Boolean(supabaseUrl && anonKey && agentKey);

let cloudAgent = null;
if (cloudMode) {
  cloudAgent = createCloudPrintAgent({
    supabaseUrl,
    anonKey,
    agentKey,
    pollSeconds: Number(process.env.PRINTSETU_POLL_SECONDS || fileCfg.pollSeconds || 5),
    dryRun: process.env.PRINTSETU_DRY_RUN === "true" || fileCfg.dryRun === true,
    version: AGENT_VERSION,
  });
  cloudAgent.startLoop().catch((err) => console.error("Cloud agent fatal:", err));
}

// Keep local HTTP API + offline fallback available on loopback/LAN unless explicitly disabled
const host = process.env.PRINTSETU_HOST || "127.0.0.1";
const port = Number(process.env.PRINTSETU_PORT || 4780);
const instance = createPrintSetuServer();

instance.server.listen(port, host, () => {
  console.log(`PrintSetu Agent v${AGENT_VERSION} listening on http://${host}:${port}`);
  console.log(`  Cloud QR-se-Print: ${cloudMode ? "ENABLED (outbound HTTPS polling)" : "not configured (set config.json for Supabase SaaS)"}`);
  console.log(`  Local Portal:      http://${host}:${port}/`);
  console.log(`  Local Admin:       http://${host}:${port}/admin`);
  console.log(`  Data directory:    ${instance.dataDir}`);
});

const shutdown = async () => {
  console.log("\nShutting down PrintSetu Agent cleanly...");
  if (cloudAgent) cloudAgent.stop();
  await instance.close();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
