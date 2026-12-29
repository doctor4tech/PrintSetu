import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";
import { createPrintSetuServer, AGENT_VERSION } from "./server.js";
import { createCloudPrintAgent } from "./cloud-agent.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const dataDir = process.env.PRINTSETU_DATA_DIR || (
  process.platform === "win32" && process.env.LOCALAPPDATA
    ? join(process.env.LOCALAPPDATA, "PrintSetuData")
    : join(homedir(), ".printsetu-data")
);
mkdirSync(dataDir, { recursive: true });
const primaryConfigPath = join(dataDir, "config.json");

function readJsonSafe(p) {
  if (!p || !existsSync(p)) return null;
  try {
    return JSON.parse(readFileSync(p, "utf8").replace(/^\uFEFF/, ""));
  } catch (e) {
    console.error(`Failed to parse ${p}:`, e.message);
    return null;
  }
}

// Optional public cloud defaults injected at installer build time (supabaseUrl + public anonKey only — zero secrets!)
const defaultCloudCfg = readJsonSafe(resolve(__dirname, "../cloud-defaults.json")) || {};
const cfgCandidates = [
  primaryConfigPath,
  resolve(__dirname, "../config.json"),
  resolve(process.cwd(), "config.json"),
];

let fileCfg = {};
let loadedConfigPath = "";
for (const p of cfgCandidates) {
  const parsed = readJsonSafe(p);
  if (parsed) {
    fileCfg = parsed;
    loadedConfigPath = p;
    console.log(`Loaded config from ${p}`);
    break;
  }
}

const initialUrl = process.env.PRINTSETU_SUPABASE_URL || fileCfg.supabaseUrl || defaultCloudCfg.supabaseUrl || "";
const initialAnon = process.env.PRINTSETU_SUPABASE_ANON_KEY || fileCfg.anonKey || defaultCloudCfg.anonKey || "";
const initialKey = process.env.PRINTSETU_AGENT_KEY || fileCfg.agentKey || "";
const initialPoll = Number(process.env.PRINTSETU_POLL_SECONDS || fileCfg.pollSeconds || 5);
const initialDryRun = process.env.PRINTSETU_DRY_RUN === "true" || fileCfg.dryRun === true;

let cloudAgent = null;
let activeKeyPrefix = "";
let activeUrl = "";

function startCloudAgent({ supabaseUrl, anonKey, agentKey, pollSeconds = 5, dryRun = false }) {
  if (cloudAgent) {
    cloudAgent.stop();
    cloudAgent = null;
  }
  activeKeyPrefix = String(agentKey).slice(0, 10);
  activeUrl = String(supabaseUrl).replace(/\/+$/, "");
  cloudAgent = createCloudPrintAgent({
    supabaseUrl: activeUrl,
    anonKey,
    agentKey,
    pollSeconds: Number(pollSeconds) || 5,
    dryRun,
    version: AGENT_VERSION,
  });
  cloudAgent.startLoop().catch((err) => console.error("Cloud agent fatal:", err));
  return cloudAgent;
}

const cloudController = {
  getStatus() {
    const base = cloudAgent ? cloudAgent.getStatus() : {
      running: false,
      connected: false,
      shop_name: null,
      short_code: null,
      last_poll_at: null,
      last_error: null,
      paused: false,
      subscription_ok: true,
      printers: [],
      jobs_printed: 0,
    };
    return {
      ...base,
      configured: Boolean(cloudAgent),
      key_prefix: activeKeyPrefix || null,
      has_default_cloud: Boolean(defaultCloudCfg.supabaseUrl && defaultCloudCfg.anonKey),
      config_path: loadedConfigPath || primaryConfigPath,
      data_dir: dataDir,
    };
  },
  async pair({ supabaseUrl, anonKey, agentKey, pollSeconds = 5, dryRun = initialDryRun }) {
    const url = String(supabaseUrl || defaultCloudCfg.supabaseUrl || "").trim().replace(/\/+$/, "");
    const anon = String(anonKey || defaultCloudCfg.anonKey || "").trim();
    const key = String(agentKey || "").trim();
    if (!url || !anon) {
      throw new Error("Cloud settings missing on this installer. Please upload your config.json file from Shop Portal → PC Agent.");
    }
    if (!/^https:\/\//i.test(url)) {
      throw new Error("Cloud URL must use HTTPS.");
    }
    if (!/^pst_[a-zA-Z0-9_-]{8,}$/.test(key)) {
      throw new Error("Agent Key must start with pst_ (copy it from Shop Portal → PC Agent → Generate / Rotate Key).");
    }

    // Verify key LIVE against cloud before saving or replacing an existing working connection
    const probe = createCloudPrintAgent({
      supabaseUrl: url,
      anonKey: anon,
      agentKey: key,
      pollSeconds: Number(pollSeconds) || 5,
      dryRun,
      version: AGENT_VERSION,
    });
    const testRes = await probe.pollOnce();

    const cfgObj = {
      mode: "cloud",
      supabaseUrl: url,
      anonKey: anon,
      agentKey: key,
      pollSeconds: Math.max(3, Math.min(60, Number(pollSeconds) || 5)),
      dryRun: Boolean(dryRun),
    };
    writeFileSync(primaryConfigPath, JSON.stringify(cfgObj, null, 2), { encoding: "utf8", mode: 0o600 });
    loadedConfigPath = primaryConfigPath;
    startCloudAgent(cfgObj);
    return {
      ok: true,
      shop: testRes.shop || null,
      status: this.getStatus(),
    };
  },
  unpair() {
    if (cloudAgent) {
      cloudAgent.stop();
      cloudAgent = null;
    }
    activeKeyPrefix = "";
    activeUrl = "";
    if (existsSync(primaryConfigPath)) {
      rmSync(primaryConfigPath, { force: true });
    }
    loadedConfigPath = "";
    return { ok: true, status: this.getStatus() };
  },
};

if (initialUrl && initialAnon && initialKey) {
  startCloudAgent({
    supabaseUrl: initialUrl,
    anonKey: initialAnon,
    agentKey: initialKey,
    pollSeconds: initialPoll,
    dryRun: initialDryRun,
  });
}

// Keep local HTTP API + offline fallback available on loopback/LAN unless explicitly disabled
const host = process.env.PRINTSETU_HOST || "127.0.0.1";
const port = Number(process.env.PRINTSETU_PORT || 4780);
const instance = createPrintSetuServer({
  dataDir,
  cloudController,
  defaultCloudConfig: defaultCloudCfg,
});

instance.server.listen(port, host, () => {
  console.log(`PrintSetu Agent v${AGENT_VERSION} listening on http://${host}:${port}`);
  console.log(`  Cloud QR-se-Print: ${cloudAgent ? "ENABLED (outbound HTTPS polling)" : "not paired yet (open http://127.0.0.1:" + port + "/admin to pair in 1 click)"}`);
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
