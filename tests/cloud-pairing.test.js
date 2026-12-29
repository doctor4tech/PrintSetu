import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync, readFileSync, existsSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPrintSetuServer } from "@printsetu/windows-agent";

function listen(server) {
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
}
function close(server) {
  return new Promise((resolve) => server.close(() => resolve()));
}

test("1-click Cloud QR-se-Print pairing API validates key, persists config.json, reports live status, and unpairs cleanly", async () => {
  const tmpDir = mkdtempSync(join(tmpdir(), "ps-pair-test-"));
  const cfgPath = join(tmpDir, "config.json");
  let state = {
    configured: false,
    connected: false,
    shop_name: null,
    short_code: null,
    key_prefix: null,
    last_poll_at: null,
    last_error: null,
    printers: [],
    has_default_cloud: true,
    data_dir: tmpDir,
  };

  const mockController = {
    getStatus: () => ({ ...state }),
    async pair({ supabaseUrl, anonKey, agentKey }) {
      if (!/^pst_[a-zA-Z0-9_-]{8,}$/.test(agentKey)) {
        throw new Error("Agent Key must start with pst_");
      }
      writeFileSync(cfgPath, JSON.stringify({ mode: "cloud", supabaseUrl, anonKey, agentKey }), "utf8");
      state = {
        ...state,
        configured: true,
        connected: true,
        shop_name: "Demo QR Shop",
        short_code: "DEMO1234",
        key_prefix: agentKey.slice(0, 10),
        last_poll_at: new Date().toISOString(),
        printers: ["Mock Laser BW"],
      };
      return { ok: true, shop: { name: "Demo QR Shop", short_code: "DEMO1234" }, status: { ...state } };
    },
    unpair() {
      if (existsSync(cfgPath)) rmSync(cfgPath, { force: true });
      state = { ...state, configured: false, connected: false, shop_name: null, short_code: null, key_prefix: null, printers: [] };
      return { ok: true, status: { ...state } };
    },
  };

  const { server } = createPrintSetuServer({
    dataDir: tmpDir,
    dryRun: true,
    cloudController: mockController,
    defaultCloudConfig: { supabaseUrl: "https://demo.supabase.co", anonKey: "anon_public_demo" },
  });
  const port = await listen(server);
  const base = `http://127.0.0.1:${port}`;

  try {
    // 1. Initially local / unconfigured
    const st0 = await (await fetch(`${base}/api/cloud/status`)).json();
    assert.equal(st0.ok, true);
    assert.equal(st0.supported, true);
    assert.equal(st0.configured, false);
    assert.equal(st0.has_default_cloud, true);

    const h0 = await (await fetch(`${base}/api/health`)).json();
    assert.equal(h0.mode, "local");
    assert.equal(h0.cloud_configured, false);

    // 2. Bad key rejected cleanly (400)
    const bad = await fetch(`${base}/api/cloud/pair`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ agent_key: "bad_key" }),
    });
    assert.equal(bad.status, 400);
    assert.equal(existsSync(cfgPath), false);

    // 3. Valid key pairs in 1 click without needing config.json file or local owner login on loopback
    const okR = await fetch(`${base}/api/cloud/pair`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ agent_key: "pst_valid_demo_key_123456" }),
    });
    assert.equal(okR.status, 200);
    const okBody = await okR.json();
    assert.equal(okBody.ok, true);
    assert.equal(okBody.shop.name, "Demo QR Shop");
    assert.equal(existsSync(cfgPath), true);

    const h1 = await (await fetch(`${base}/api/health`)).json();
    assert.equal(h1.mode, "cloud");
    assert.equal(h1.cloud_configured, true);
    assert.equal(h1.cloud_status.connected, true);
    assert.equal(h1.cloud_status.shop_name, "Demo QR Shop");

    // 4. Unpair removes config.json and resets status cleanly
    const unR = await fetch(`${base}/api/cloud/unpair`, { method: "POST" });
    assert.equal(unR.status, 200);
    assert.equal(existsSync(cfgPath), false);
    const h2 = await (await fetch(`${base}/api/health`)).json();
    assert.equal(h2.mode, "local");
    assert.equal(h2.cloud_configured, false);
  } finally {
    await close(server);
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Windows Agent 1-click pairing UI and CI public cloud defaults are wired cleanly", () => {
  const html = readFileSync("apps/admin-portal/index.html", "utf8");
  const cli = readFileSync("apps/windows-agent/src/cli.js", "utf8");
  const wf = readFileSync(".github/workflows/build-windows-agent.yml", "utf8");
  const gi = readFileSync(".gitignore", "utf8");

  assert.match(html, /id="cloud-pair-card"/);
  assert.match(html, /id="cp-key"/);
  assert.match(html, /id="cp-connect"/);
  assert.match(html, /id="cp-file"/);
  assert.match(html, /\/api\/cloud\/pair/);
  assert.match(html, /\/api\/cloud\/status/);
  assert.doesNotMatch(html, /aentgtjbgwhjksjcjuio/i);
  assert.doesNotMatch(html, /supabase/i);

  assert.match(cli, /cloud-defaults\.json/);
  assert.match(cli, /cloudController/);
  assert.match(wf, /cloud-defaults\.json/);
  assert.match(gi, /apps\/windows-agent\/cloud-defaults\.json/);
});
