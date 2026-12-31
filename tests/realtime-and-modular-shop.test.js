import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";

test("Shop Portal is modularized into HTML shell + external CSS/JS assets with zero bundler", () => {
  const html = readFileSync("apps/admin-portal/shop.html", "utf8");
  const lines = html.split("\n").length;
  assert.ok(lines < 900, `Expected shop.html shell < 900 lines, got ${lines}`);
  assert.match(html, /href="\.\/assets\/shop\.css"/);
  assert.match(html, /src="\.\/assets\/realtime-client\.js"/);
  assert.match(html, /src="\.\/assets\/shop\.js"/);
  assert.ok(existsSync("apps/admin-portal/assets/shop.css"));
  assert.ok(existsSync("apps/admin-portal/assets/realtime-client.js"));
  assert.ok(existsSync("apps/admin-portal/assets/shop.js"));
  assert.doesNotMatch(html, /<style>/i, "Main styles should live in assets/shop.css");
  assert.match(html, /id="q-live-pill"/, "Queue toolbar should show Realtime live status pill");
});

test("Realtime broadcast helper sends zero-PII invalidation events and wires Shop & Customer portals", () => {
  const api = readFileSync("supabase/functions/printsetu-api/index.ts", "utf8");
  assert.match(api, /async function broadcastRealtime/);
  assert.match(api, /\/realtime\/v1\/api\/broadcast/);
  assert.match(api, /function notifyOrderUpdate/);
  assert.match(api, /ps_shop_\$\{String\(opts\.tenantId\)\}/);
  assert.match(api, /ps_track_\$\{String\(opts\.trackingHash\)\.slice\(0, 32\)\}/);
  assert.match(api, /realtime_topic:\s*`ps_track_\$\{hash\.slice\(0, 32\)\}`/);

  const helperStart = api.indexOf("function notifyOrderUpdate");
  const helperEnd = api.indexOf("async function getAuthUser", helperStart);
  assert.ok(helperStart > 0 && helperEnd > helperStart);
  const helperBody = api.slice(helperStart, helperEnd);
  assert.doesNotMatch(helperBody, /customer_name|customer_phone|storage_path|file_name|customer_upi_ref/i, "Realtime broadcast payload must never include PII or file paths");

  for (const ev of ["UPLOAD_FINALIZED", "CUSTOMER_UPI_CLAIMED", "JOB_PROCESSING", "PRINT_COMPLETED", "PRINT_FAILED", "JOB_APPROVED", "JOB_RETRIED", "JOB_CANCELLED", "PAYMENT_RECORDED", "QUICK_BILL_CREATED"]) {
    assert.ok(api.includes(`"${ev}"`), `Missing broadcast event ${ev}`);
  }

  const shopRt = readFileSync("apps/admin-portal/assets/realtime-client.js", "utf8");
  const custRt = readFileSync("apps/customer-portal/realtime-client.js", "utf8");
  assert.equal(shopRt, custRt, "Shared realtime-client.js copies must stay identical");
  assert.match(shopRt, /\/realtime\/v1\/websocket\?apikey=/);
  assert.match(shopRt, /phx_join/);
  assert.match(shopRt, /heartbeat/);
  assert.match(shopRt, /visibilitychange/);

  const shopJs = readFileSync("apps/admin-portal/assets/shop.js", "utf8");
  assert.match(shopJs, /window\.PrintSetuRealtime\.connect/);
  assert.match(shopJs, /stopShopRealtime\(\)/);
  assert.match(shopJs, /30000\s*:\s*8000/);

  const cust = readFileSync("apps/customer-portal/index.html", "utf8");
  assert.match(cust, /src="\.\/realtime-client\.js"/);
  assert.match(cust, /window\.PrintSetuRealtime\.connect/);
  assert.match(cust, /wsLive\s*\?\s*15000\s*:\s*4000/);

  const sw = readFileSync("apps/customer-portal/sw.js", "utf8");
  assert.match(sw, /printsetu-customer-v14/);
  assert.match(sw, /"\.\/realtime-client\.js"/);
});
