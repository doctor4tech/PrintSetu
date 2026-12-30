import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPrintSetuServer } from "@printsetu/windows-agent";
import { readShopPortal } from "./helpers/read-shop.js";

function listen(server) {
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
}
function close(server) {
  return new Promise((resolve) => server.close(() => resolve()));
}

test("In-app Windows updater downloads, verifies SHA-256, rejects corrupt files, applies, and prompts relaunch", async () => {
  const payload = Buffer.from("FAKE-PRINTSETU-INSTALLER-PAYLOAD-V99");
  const goodSha = createHash("sha256").update(payload).digest("hex");
  let serveCorrupt = false;
  let feedPort = 0;

  const feedSrv = http.createServer((req, res) => {
    if (req.url.startsWith("/latest-version.json")) {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({
        release_tag: "v9.9.9",
        windows: {
          version: "9.9.9",
          url: `http://127.0.0.1:${feedPort}/PrintSetu-Setup.exe`,
          sha256_url: `http://127.0.0.1:${feedPort}/PrintSetu-Setup.exe.sha256`,
          size_bytes: payload.length,
        },
      }));
    }
    if (req.url.startsWith("/PrintSetu-Setup.exe.sha256")) {
      res.writeHead(200, { "content-type": "text/plain" });
      return res.end(`${goodSha}  PrintSetu-Setup.exe\n`);
    }
    if (req.url.startsWith("/PrintSetu-Setup.exe")) {
      const body = serveCorrupt ? Buffer.from("CORRUPT-BYTES-DO-NOT-TRUST") : payload;
      res.writeHead(200, { "content-type": "application/octet-stream", "content-length": String(body.length) });
      return res.end(body);
    }
    res.writeHead(404); res.end();
  });
  feedPort = await listen(feedSrv);

  const tmpDir = mkdtempSync(join(tmpdir(), "ps-upd-test-"));
  const { server: appSrv } = createPrintSetuServer({
    dataDir: tmpDir,
    dryRun: true,
    updateFeedUrl: `http://127.0.0.1:${feedPort}/latest-version.json`,
    allowHttpUpdates: true,
  });
  const appPort = await listen(appSrv);
  const base = `http://127.0.0.1:${appPort}`;

  try {
    // 1. Setup owner account
    const setupR = await fetch(`${base}/api/setup`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ business_name: "Test Print", branch_code: "TP", owner_name: "Owner", owner_email: "owner@upd.test", owner_password: "StrongPassword123!" }),
    });
    assert.equal(setupR.status, 201);
    const { token } = await setupR.json();
    const auth = { "content-type": "application/json", authorization: `Bearer ${token}` };

    // 2. Unauthenticated download must fail closed (401)
    const unauthR = await fetch(`${base}/api/updates/download`, { method: "POST" });
    assert.equal(unauthR.status, 401);

    // 3. Check sees v9.9.9 update available
    const chk = await (await fetch(`${base}/api/updates/check`, { headers: auth })).json();
    assert.equal(chk.ok, true);
    assert.equal(chk.update_available, true);
    assert.equal(chk.windows.version, "9.9.9");

    // 4. Corrupt checksum must fail closed (422) and NOT leave file staged
    serveCorrupt = true;
    const badR = await fetch(`${base}/api/updates/download`, { method: "POST", headers: auth });
    assert.equal(badR.status, 422);
    assert.equal(existsSync(join(tmpDir, "updates", "PrintSetu-Setup-9.9.9.exe")), false);

    // 5. Valid checksum downloads, verifies, and marks READY + relaunch_required
    serveCorrupt = false;
    const okR = await fetch(`${base}/api/updates/download`, { method: "POST", headers: auth });
    assert.equal(okR.status, 200);
    const okBody = await okR.json();
    assert.equal(okBody.state, "READY");
    assert.equal(okBody.verified, true);
    assert.equal(okBody.sha256, goodSha);
    assert.equal(okBody.relaunch_required, true);

    const st = await (await fetch(`${base}/api/updates/status`, { headers: auth })).json();
    assert.equal(st.state, "READY");
    assert.equal(st.ready, true);

    // 6. Apply stages safely (dry_run on non-Windows) and requires relaunch
    const apply = await (await fetch(`${base}/api/updates/apply`, { method: "POST", headers: auth })).json();
    assert.equal(apply.ok, true);
    assert.equal(apply.relaunch_required, true);
    assert.equal(apply.dry_run, true);

    // 7. Restart endpoint responds cleanly
    const rst = await (await fetch(`${base}/api/agent/restart`, { method: "POST", headers: auth })).json();
    assert.equal(rst.ok, true);
  } finally {
    await close(appSrv);
    await close(feedSrv);
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Native Android updater plugin, FileProvider, Relaunch modal, and CI hooks are wired across all APKs", () => {
  const java = readFileSync("apps/android-shared/PrintSetuUpdaterPlugin.java", "utf8");
  const xml = readFileSync("apps/android-shared/file_paths.xml", "utf8");
  const patcher = readFileSync("apps/android-shared/patch-android-updater.py", "utf8");
  const js = readFileSync("apps/admin-portal/assets/app-updater.js", "utf8");
  const shop = readShopPortal();
  const sa = readFileSync("apps/admin-portal/super-admin.html", "utf8");
  const counter = readFileSync("apps/android-counter/www/index.html", "utf8");
  const localPortal = readFileSync("apps/admin-portal/index.html", "utf8");
  const roleWf = readFileSync(".github/workflows/build-role-apks.yml", "utf8");
  const counterWf = readFileSync(".github/workflows/validate-android-counter.yml", "utf8");

  assert.match(java, /downloadAndInstallApk/);
  assert.match(java, /restartApp/);
  assert.match(java, /SHA-256/);
  assert.match(java, /FileProvider\.getUriForFile/);
  assert.match(java, /signatureMismatch/);
  assert.match(java, /getPackageArchiveInfo/);
  assert.match(xml, /cache-path/);
  assert.match(patcher, /REQUEST_INSTALL_PACKAGES/);
  assert.match(patcher, /registerPlugin\(PrintSetuUpdaterPlugin\.class\)/);
  assert.match(js, /PrintSetuUpdaterClient/);
  assert.match(js, /Relaunch App/);
  assert.match(js, /signatureMismatch/);
  for (const h of [shop, sa, counter, localPortal]) {
    assert.match(h, /app-updater\.js/);
  }
  assert.match(shop, /shop-upd-cur-ver/);
  assert.match(shop, /fb-upd-ver/);
  assert.match(shop, /getInstalledVersion/);
  assert.match(sa, /fb-sa-upd-ver/);
  assert.match(sa, /getInstalledVersion/);
  assert.match(counter, /getInstalledVersion/);
  assert.match(localPortal, /\/api\/updates\/download/);
  assert.match(localPortal, /\/api\/updates\/apply/);
  assert.match(roleWf, /patch-android-updater\.py/);
  assert.match(roleWf, /configure-signing\.py/);
  assert.match(roleWf, /assembleRelease/);
  assert.match(roleWf, /ANDROID_KEYSTORE_BASE64/);
  assert.match(counterWf, /patch-android-updater\.py/);
  assert.match(counterWf, /configure-signing\.py/);
  assert.match(counterWf, /assembleRelease/);
  assert.match(counterWf, /ANDROID_KEYSTORE_BASE64/);
  assert.equal(existsSync("apps/android-shared/configure-signing.py"), true);
});
