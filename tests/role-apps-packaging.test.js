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
  assert.match(shopCfg, /appName:\s*"Setu Shop"/);
  assert.match(adminCfg, /appId:\s*"com\.printsetu\.admin"/);
  assert.match(adminCfg, /appName:\s*"Setu Admin"/);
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
  assert.doesNotMatch(dlHtml, /PrintSetu-Counter\.apk/);
  assert.doesNotMatch(dlHtml, /PrintSetu-Setup\.exe/);
});

test("PrintSetu marketing website includes features, live plans, install guide, downloads, purchase builder, and white-label hygiene", () => {
  const siteHtml = readFileSync("apps/customer-portal/site/index.html", "utf8");
  const siteCss = readFileSync("apps/customer-portal/site/site.css", "utf8");
  const siteJs = readFileSync("apps/customer-portal/site/site.js", "utf8");
  assert.equal(existsSync("apps/customer-portal/assets/brand/printsetu-hero.jpg"), true);

  for (const sec of ['id="features"', 'id="tools"', 'id="pricing"', 'id="install"', 'id="downloads"', 'id="purchase"', 'id="faq"']) {
    assert.match(siteHtml, new RegExp(sec), `Missing section ${sec}`);
  }
  assert.match(siteHtml, /PrintSetu-Shop-Setup\.exe/);
  assert.match(siteHtml, /PrintSetu-Shop\.apk/);
  assert.doesNotMatch(siteHtml, /PrintSetu-Counter\.apk|PrintSetu-Setup\.exe/);
  assert.doesNotMatch(siteHtml, /super[\s-]?admin|PrintSetu-Admin-Setup\.exe|PrintSetu-Admin\.apk|com\.printsetu\.admin/i);
  assert.doesNotMatch(siteJs, /windows_admin|site-dl-admin|super[\s-]?admin/i);
  assert.match(siteJs, /admin-plans-list/);
  assert.match(siteJs, /latest-version\.json/);
  assert.match(siteJs, /buildQuoteText/);
  assert.ok(siteCss.length > 1000);

  // White-label hygiene (only runtime cloud-config.js references supabaseUrl/AnonKey in JS)
  assert.doesNotMatch(siteHtml, /aentgtjbgwhjksjcjuio|supabase/i);
  assert.doesNotMatch(siteJs, /aentgtjbgwhjksjcjuio/i);
});

test("Unified dark mode, zero-FOUC loader, light print output, and compact mobile chrome work across Shop, Admin, and Customer portals", () => {
  const shop = readFileSync("apps/admin-portal/shop.html", "utf8");
  const admin = readFileSync("apps/admin-portal/super-admin.html", "utf8");
  const cust = readFileSync("apps/customer-portal/index.html", "utf8");
  const sw = readFileSync("apps/customer-portal/sw.js", "utf8");

  for (const [name, html, btnId] of [
    ["shop", shop, "theme-toggle-btn"],
    ["admin", admin, "sa-theme-btn"],
    ["customer", cust, "cust-theme-btn"],
  ]) {
    assert.match(html, /localStorage\.getItem\("ps-theme"\)/, `${name} missing early theme loader`);
    assert.match(html, /html\[data-theme="dark"\]/, `${name} missing dark mode CSS tokens`);
    assert.match(html, new RegExp(`id="${btnId}"`), `${name} missing theme toggle button`);
  }
  // Keep printed standees/PDF reports crisp white & QR codes scannable in dark mode
  assert.match(shop, /@media print\{\s*html,body,html\[data-theme="dark"\]\{background:#fff!important/);
  assert.match(shop, /#home-pr-route-summary\{flex-wrap:nowrap!important;overflow-x:auto!important/);
  assert.match(cust, /\.upi-qr-box.*background:#fff!important/);
  assert.match(sw, /printsetu-customer-v11/);
});


