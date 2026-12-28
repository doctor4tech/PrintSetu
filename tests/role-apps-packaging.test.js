import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";

test("Separate PrintSetu Shop and PrintSetu Admin Android APKs and PWA manifests are cleanly isolated", () => {
  const shopCfg = readFileSync("apps/android-shop/capacitor.config.ts", "utf8");
  const adminCfg = readFileSync("apps/android-admin/capacitor.config.ts", "utf8");
  const shopEntry = readFileSync("apps/android-shop/www/index.html", "utf8");
  const adminEntry = readFileSync("apps/android-admin/www/index.html", "utf8");
  const shopManifest = JSON.parse(readFileSync("apps/admin-portal/shop.webmanifest", "utf8"));
  const adminManifest = JSON.parse(readFileSync("apps/admin-portal/super-admin.webmanifest", "utf8"));
  const shopHtml = readFileSync("apps/admin-portal/shop.html", "utf8");
  const adminHtml = readFileSync("apps/admin-portal/super-admin.html", "utf8");
  const roleWf = readFileSync(".github/workflows/build-role-apks.yml", "utf8");
  const relWf = readFileSync(".github/workflows/publish-prerelease.yml", "utf8");
  const pagesWf = readFileSync(".github/workflows/pages-pwa.yml", "utf8");
  const dlHtml = readFileSync("apps/customer-portal/downloads.html", "utf8");

  // Distinct Android package IDs & names
  assert.match(shopCfg, /appId:\s*"com\.printsetu\.shop"/);
  assert.match(shopCfg, /appName:\s*"PrintSetu Shop"/);
  assert.match(adminCfg, /appId:\s*"com\.printsetu\.admin"/);
  assert.match(adminCfg, /appName:\s*"PrintSetu Admin"/);
  assert.equal(existsSync("apps/android-shop/www/icon.png"), true);
  assert.equal(existsSync("apps/android-admin/www/icon.png"), true);

  // Direct standalone launch entrypoints & white-label hygiene
  assert.match(shopEntry, /\.\/admin\/shop\.html\?android=1&standalone=1&app=shop/);
  assert.match(adminEntry, /\.\/admin\/super-admin\.html\?android=1&standalone=1&app=admin/);
  assert.doesNotMatch(shopEntry + adminEntry, /aentgtjbgwhjksjcjuio|supabase/i);

  // Distinct installable PWA manifests
  assert.equal(shopManifest.start_url, "./shop.html");
  assert.equal(adminManifest.start_url, "./super-admin.html");
  assert.match(shopHtml, /shop\.webmanifest/);
  assert.match(adminHtml, /super-admin\.webmanifest/);
  assert.match(shopHtml, /isStandaloneApp/);
  assert.match(adminHtml, /isStandaloneApp/);
  assert.match(adminHtml, /id="sa-upd-modal"/);
  assert.match(adminHtml, /id="sa-upd-btn"/);
  assert.match(shopHtml, /id="shop-feat-grid"/);
  assert.match(shopHtml, /id="shop-back-bar"/);
  assert.match(shopHtml, /id="tab-updates"/);
  assert.match(shopHtml, /\.\.\/customer\/index\.html/);
  assert.match(shopHtml, /safe-area-inset-top/);
  assert.match(adminHtml, /id="sa-feat-grid"/);
  assert.match(adminHtml, /id="sa-back-bar"/);
  assert.match(adminHtml, /safe-area-inset-top/);
  const patcher = readFileSync("apps/android-shared/patch-android-updater.py", "utf8");
  assert.match(patcher, /setDecorFitsSystemWindows/);

  // CI, Release, Version feed, and Downloads page cover both APKs
  assert.match(roleWf, /PrintSetu-Shop\.apk/);
  assert.match(roleWf, /PrintSetu-Admin\.apk/);
  assert.match(roleWf, /www\/admin\/cloud-config\.js/);
  assert.match(relWf, /PrintSetu-Shop\.apk/);
  assert.match(relWf, /PrintSetu-Admin\.apk/);
  assert.match(pagesWf, /"shop":\s*pack/);
  assert.match(pagesWf, /"admin":\s*pack/);
  assert.match(dlHtml, /PrintSetu-Shop\.apk/);
  assert.match(dlHtml, /PrintSetu-Admin\.apk/);
});
