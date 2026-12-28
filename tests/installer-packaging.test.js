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
