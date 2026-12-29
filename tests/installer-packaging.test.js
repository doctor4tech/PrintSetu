import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("Windows installer bundles node.exe, SumatraPDF.exe, and symlink-free node_modules while preserving PrintSetuData", () => {
  const iss = readFileSync("installers/windows/PrintSetu-Setup.iss", "utf8");
  const bat = readFileSync("apps/windows-agent/scripts/start-agent.bat", "utf8");
  const vbs = readFileSync("apps/windows-agent/scripts/run-hidden.vbs", "utf8");
  const wf = readFileSync(".github/workflows/build-windows-agent.yml", "utf8");

  assert.match(iss, /Source: "build\\node\.exe";/);
  assert.match(iss, /Source: "build\\SumatraPDF\.exe";/);
  assert.match(iss, /Source: "build\\node_modules\\\*";/);
  assert.doesNotMatch(iss, /build\\node\.exe.*skipifsourcedoesntexist/);
  assert.doesNotMatch(iss, /build\\SumatraPDF\.exe.*skipifsourcedoesntexist/);
  assert.match(iss, /PrintSetuData\\logs\\agent\.log/);
  assert.match(iss, /PrepareToInstall/);
  assert.match(iss, /UninstallRun/);

  // Launcher resolves 3 directories up from apps\windows-agent\scripts to install root
  assert.match(bat, /%~dp0\.\.\\\.\.\\\.\./);
  assert.match(bat, /PRINTSETU_DATA_DIR=%LOCALAPPDATA%\\PrintSetuData/);
  assert.match(bat, /PRINTSETU_SUMATRA_PATH=%APP_ROOT%\\SumatraPDF\.exe/);
  assert.match(vbs, /\\\.\.\\\.\.\\\.\./);

  // CI workflow verifies Node SHA-256, smoke tests bundled layout, and emits installer checksum
  assert.match(wf, /SHASUMS256\.txt/);
  assert.match(wf, /node:sqlite/);
  assert.match(wf, /SumatraPDF-/);
  assert.match(wf, /Smoke-test bundled Windows runtime layout/);
  assert.match(wf, /PrintSetu-Setup\.exe\.sha256/);
  assert.match(wf, /app-version\.json/);

  const srv = readFileSync("apps/windows-agent/src/server.js", "utf8");
  const pagesWf = readFileSync(".github/workflows/pages-pwa.yml", "utf8");
  assert.match(srv, /\/api\/updates\/check/);
  assert.match(srv, /app-version\.json/);
  assert.match(pagesWf, /latest-version\.json/);
});

test("Separate PrintSetu Shop and Super Admin Windows installers have distinct AppIds, icons, and zero Admin agent bloat", () => {
  const shopIss = readFileSync("installers/windows/PrintSetu-Shop-Setup.iss", "utf8");
  const adminIss = readFileSync("installers/windows/PrintSetu-Admin-Setup.iss", "utf8");
  const legacyIss = readFileSync("installers/windows/PrintSetu-Setup.iss", "utf8");
  const launcher = readFileSync("installers/windows/launch-app-url.vbs", "utf8");
  const wf = readFileSync(".github/workflows/build-windows-agent.yml", "utf8");
  const relWf = readFileSync(".github/workflows/publish-prerelease.yml", "utf8");
  const pagesWf = readFileSync(".github/workflows/pages-pwa.yml", "utf8");
  const dlHtml = readFileSync("apps/customer-portal/downloads.html", "utf8");

  // Shop installer bundles PC Agent, preserves PrintSetuData, upgrades legacy PrintSetu-Setup cleanly
  assert.match(shopIss, /OutputBaseFilename=PrintSetu-Shop-Setup/);
  assert.match(shopIss, /SetupIconFile=shop\.ico/);
  assert.match(shopIss, /Source: "build\\node\.exe";/);
  assert.match(shopIss, /Source: "build\\SumatraPDF\.exe";/);
  assert.match(shopIss, /PrintSetuData/);
  assert.match(shopIss, /shop\.html\?standalone=1/);
  assert.match(shopIss, /127\.0\.0\.1:4780\/admin/);
  assert.match(shopIss, /PrepareToInstall/);

  // Admin installer is lightweight (NO Node.js, NO SumatraPDF, NO local port 4780) with separate AppId & dir
  assert.match(adminIss, /OutputBaseFilename=PrintSetu-Admin-Setup/);
  assert.match(adminIss, /SetupIconFile=admin\.ico/);
  assert.match(adminIss, /DefaultDirName=\{localappdata\}\\PrintSetuAdmin/);
  assert.match(adminIss, /super-admin\.html\?standalone=1/);
  const adminIssActive = adminIss.split(/\r?\n/).filter((l) => !/^\s*;/.test(l)).join("\n");
  assert.doesNotMatch(adminIssActive, /node\.exe/i);
  assert.doesNotMatch(adminIssActive, /SumatraPDF/i);
  assert.doesNotMatch(adminIssActive, /4780/);

  const shopId = shopIss.match(/AppId=\{\{([^}]+)\}/)?.[1];
  const adminId = adminIss.match(/AppId=\{\{([^}]+)\}/)?.[1];
  const legacyId = legacyIss.match(/AppId=\{\{([^}]+)\}/)?.[1];
  assert.ok(shopId && adminId && legacyId);
  assert.equal(shopId, legacyId, "Shop installer should upgrade legacy PrintSetu-Setup in place");
  assert.notEqual(adminId, shopId, "Super Admin installer must have its own distinct AppId");

  assert.match(launcher, /msedge\.exe/);
  assert.match(launcher, /chrome\.exe/);
  assert.match(launcher, /--app=/);

  for (const text of [wf, relWf, pagesWf]) {
    assert.match(text, /PrintSetu-Shop-Setup\.exe/);
    assert.match(text, /PrintSetu-Admin-Setup\.exe/);
  }
  assert.match(pagesWf, /"windows_shop"/);
  assert.match(pagesWf, /"windows_admin"/);
  assert.match(dlHtml, /id="dl-win-shop"/);
  assert.match(dlHtml, /id="dl-win-admin"/);
  assert.doesNotMatch(dlHtml, /supabase/i);
  assert.doesNotMatch(dlHtml, /aentgtjbgwhjksjcjuio/i);
});
