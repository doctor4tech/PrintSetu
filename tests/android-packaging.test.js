import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("Android Counter app uses dedicated com.printsetu.counter identity, API_BASE portal, and APK verification CI", () => {
  const cap = readFileSync("apps/android-counter/capacitor.config.ts", "utf8");
  const entry = readFileSync("apps/android-counter/www/index.html", "utf8");
  const portal = readFileSync("apps/admin-portal/index.html", "utf8");
  const wf = readFileSync(".github/workflows/validate-android-counter.yml", "utf8");
  const helpers = readFileSync("apps/windows-agent/src/helpers.js", "utf8");

  assert.match(cap, /appId:\s*"com\.printsetu\.counter"/);
  assert.match(cap, /appName:\s*"PrintSetu Counter"/);
  assert.match(cap, /cleartext:\s*true/);
  assert.match(entry, /\/api\/health/);
  assert.match(entry, /portal\.html\?android=1/);
  assert.match(portal, /PRINTSETU_API_BASE/);
  assert.match(portal, /printsetu-counter-server/);
  assert.match(helpers, /capacitor:\/\/localhost/);
  assert.match(wf, /assembleDebug/);
  assert.match(wf, /apksigner/);
  assert.match(wf, /aapt.*dump badging/);
  assert.match(wf, /PrintSetu-Counter\.apk\.sha256/);
});
