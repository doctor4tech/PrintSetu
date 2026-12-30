import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { readShopPortal } from "./helpers/read-shop.js";

test("Android Counter app uses dedicated com.printsetu.counter identity, API_BASE portal, and APK verification CI", () => {
  const cap = readFileSync("apps/android-counter/capacitor.config.ts", "utf8");
  const entry = readFileSync("apps/android-counter/www/index.html", "utf8");
  const portal = readFileSync("apps/admin-portal/index.html", "utf8");
  const wf = readFileSync(".github/workflows/validate-android-counter.yml", "utf8");
  const helpers = readFileSync("apps/windows-agent/src/helpers.js", "utf8");

  assert.match(cap, /appId:\s*"com\.printsetu\.counter"/);
  assert.match(cap, /appName:\s*"PrintSetu"/);
  assert.match(cap, /cleartext:\s*true/);
  assert.match(entry, /\/api\/health/);
  assert.match(entry, /portal\.html\?android=1/);
  assert.match(entry, /\.\/admin\/shop\.html\?android=1/);
  assert.match(entry, /\.\/admin\/super-admin\.html\?android=1/);
  assert.match(entry, /\.\/admin\/cloud-config\.js/);
  assert.doesNotMatch(entry, /aentgtjbgwhjksjcjuio/i);
  assert.doesNotMatch(entry, /custom Supabase|Supabase URL|Supabase Cloud|Supabase project/i);
  assert.match(portal, /PRINTSETU_API_BASE/);
  assert.match(portal, /printsetu-counter-server/);
  assert.match(helpers, /capacitor:\/\/localhost/);
  assert.match(wf, /www\/admin\/cloud-config\.js/);
  assert.match(wf, /www\/customer/);
  assert.match(wf, /assembleRelease/);
  assert.match(wf, /EXPECTED_CERT_SHA256/);
  assert.match(wf, /apksigner/);
  assert.match(wf, /aapt.*dump badging/);
  assert.match(wf, /PrintSetu-Counter\.apk\.sha256/);

  const shop = readShopPortal();
  const sa = readFileSync("apps/admin-portal/super-admin.html", "utf8");
  assert.match(shop, /back-apps-hdr/);
  assert.match(sa, /back-apps-hdr/);

  // In-app update check buttons & real build version stamping
  assert.match(entry, /id="upd-check"/);
  assert.match(entry, /app-version\.json/);
  assert.match(entry, /latest-version\.json/);
  assert.match(wf, /app-version\.json/);
  assert.match(portal, /id="upd-check-btn"/);
  assert.match(portal, /\/api\/updates\/check/);
  assert.match(shop, /id="shop-upd-check"/);
});

test("All Android APKs generate proper 108dp safe-zone adaptive launcher icons", () => {
  const gen = readFileSync("apps/android-shared/generate-launcher-icons.py", "utf8");
  const roleWf = readFileSync(".github/workflows/build-role-apks.yml", "utf8");
  const counterWf = readFileSync(".github/workflows/validate-android-counter.yml", "utf8");

  assert.match(gen, /"mipmap-mdpi":\s*108/);
  assert.match(gen, /"mipmap-xxxhdpi":\s*432/);
  assert.match(gen, /ic_launcher_background\.png/);
  assert.match(gen, /ic_launcher_foreground\.png/);
  assert.match(gen, /@mipmap\/ic_launcher_background/);
  assert.match(gen, /@mipmap\/ic_launcher_foreground/);
  assert.match(roleWf, /generate-launcher-icons\.py/);
  assert.match(counterWf, /generate-launcher-icons\.py/);
});

