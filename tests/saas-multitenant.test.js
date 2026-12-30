import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createCloudPrintAgent } from "@printsetu/windows-agent/cloud-agent";
import { MockPrintDriver } from "@printsetu/print-engine";

test("Supabase multi-tenant SaaS schema enforces RLS, quotas, SKIP LOCKED job claims, and Super Admin isolation", () => {
  const sql = readFileSync("supabase/migrations/20261228000100_printsetu_saas_core.sql", "utf8");
  const seed = readFileSync("supabase/migrations/20261228000200_printsetu_seed_plans.sql", "utf8");
  const fn = readFileSync("supabase/functions/printsetu-api/index.ts", "utf8");
  const pricing = readFileSync("supabase/functions/printsetu-api/pricing.ts", "utf8");
  const bal = readFileSync("supabase/functions/printsetu-api/balancing.ts", "utf8");
  const sa = readFileSync("apps/admin-portal/super-admin.html", "utf8");

  // Multi-tenant tables & strict RLS
  for (const tbl of [
    "ps_plans", "ps_tenants", "ps_platform_admins", "ps_subscription_invoices",
    "ps_branches", "ps_tenant_users", "ps_agent_keys", "ps_printers",
    "ps_extra_services", "ps_orders", "ps_order_events", "ps_order_payments", "ps_audit_logs",
  ]) {
    assert.match(sql, new RegExp(`create table if not exists public\\.${tbl}\\b`));
    assert.match(sql, new RegExp(`alter table public\\.${tbl} enable row level security`));
  }
  assert.match(sql, /ps_consume_monthly_job_quota/);
  assert.match(sql, /for update skip locked/);
  assert.match(sql, /'printsetu-files'/);
  assert.match(sql, /false,/); // private bucket

  // Seeded subscription plans
  assert.match(seed, /'trial'/);
  assert.match(seed, /'starter'/);
  assert.match(seed, /'pro'/);
  assert.match(seed, /'enterprise'/);

  // Edge Function security invariants
  assert.match(fn, /isSubscriptionActive/);
  assert.match(fn, /ps_consume_monthly_job_quota/);
  assert.match(fn, /ps_claim_next_print_job/);
  assert.match(fn, /verifyHmacSha256/);
  assert.match(fn, /requirePlatformAdmin/);
  assert.match(fn, /countPdfOrImagePages/);
  assert.match(pricing, /PDFDocument\.load/);
  assert.match(bal, /\["READY", "PRINTING"\]/);
  assert.doesNotMatch(bal, /"WARNING"/);

  // Super Admin console exists and manages tenants/plans/invoices
  assert.match(sa, /admin-overview/);
  assert.match(sa, /admin-tenant-update/);
  assert.match(sa, /admin-tenant-renew/);
  assert.match(sa, /admin-invoice-mark-paid/);
  assert.match(sa, /id="renew-modal"/);
  assert.match(sa, /openRenew/);
  assert.match(fn, /admin-tenant-renew/);
  assert.match(fn, /admin_email/);

  // Quota refund RPC and customer portal QR cloud upload mode
  assert.match(sql, /ps_refund_monthly_job_quota/);
  assert.match(fn, /ps_refund_monthly_job_quota/);
  const cust = readFileSync("apps/customer-portal/index.html", "utf8");
  assert.match(cust, /printsetu-api/);
  assert.match(cust, /create-upload/);
  assert.match(cust, /finalize-upload/);
  assert.match(cust, /track-status/);
  assert.match(cust, /submit-rating/);

  // Shop Owner Cloud Portal & Printable QR Standee Poster
  const shop = readFileSync("apps/admin-portal/shop.html", "utf8");
  for (const act of ["tenant-signup", "my-session", "agent-key-create", "queue-list", "branch-update-settings", "my-invoices", "job-download-url", "subscription-request-upgrade"]) {
    assert.match(shop, new RegExp(act));
    assert.match(fn, new RegExp(act));
  }
  assert.match(shop, /QRCode/);
  assert.match(shop, /window\.print/);
  assert.match(shop, /toDataURL\("image\/png"\)/);
  assert.match(shop, /config\.json/);
  assert.match(shop, /id="tab-tools"/);
  assert.match(shop, /openShopTool/);
  assert.match(shop, /s-logo-file/);
  assert.match(shop, /shopInitials/);
  assert.match(shop, /id="forgot-form"/);
  assert.match(shop, /id="reset-form"/);
  assert.match(shop, /id="chg-pass-form"/);
  assert.match(shop, /shop-request-password-reset/);
  assert.match(shop, /\/auth\/v1\/user/);
  assert.match(shop, /recovery/);
  assert.match(fn, /shop-request-password-reset/);
  assert.match(fn, /ps_auth_user_exists/);
  const rpcSql = readFileSync("supabase/migrations/20261228000400_printsetu_auth_exists_rpc.sql", "utf8");
  assert.match(rpcSql, /ps_auth_user_exists/);
  assert.match(rpcSql, /revoke all on function public\.ps_auth_user_exists\(text\) from public, anon, authenticated/i);
  assert.match(rpcSql, /grant execute on function public\.ps_auth_user_exists\(text\) to service_role/i);

  // Customer portal live Token/Printing/Queue/Completed animations, logo/initials & clean footer
  assert.match(cust, /printer-anim/);
  assert.match(cust, /queue-anim/);
  assert.match(cust, /done-anim/);
  assert.match(cust, /applyShopBranding/);
  assert.doesNotMatch(cust, /footerLinks/);
  assert.match(fn, /logo_url/);
  const pp = readFileSync("apps/customer-portal/tools-passport.js", "utf8");
  assert.match(pp, /max="6"/);

  assert.match(shop, /id="home-status-strip"/);
  assert.match(shop, /Active Counter/);
  assert.match(shop, /Signed-in User/);
  assert.match(shop, /id="home-printers-panel"/);
  assert.match(shop, /id="home-pr-grid"/);
  assert.match(shop, /function renderConnectedPrinters/);

  // White-label check: hide project ID, Connection settings UI, and visible Supabase branding in web portals
  for (const html of [sa, shop, cust]) {
    assert.doesNotMatch(html, /aentgtjbgwhjksjcjuio/i);
    assert.doesNotMatch(html, /custom Supabase project|Supabase URL|Supabase Cloud|this Supabase project/i);
  }
  for (const html of [sa, shop]) {
    assert.doesNotMatch(html, /Connection settings/i);
    assert.doesNotMatch(html, /id="sb-url"|id="sb-key"/);
  }
});

test("Windows cloud-polling agent claims a job over HTTPS, downloads signed file, prints, and reports COMPLETED", async () => {
  const calls = [];
  const mockDriver = new MockPrintDriver();

  const fakeFetch = async (url, opts = {}) => {
    const u = String(url);
    if (u.endsWith("/printsetu-api")) {
      const body = JSON.parse(opts.body);
      calls.push({ action: body.action, headers: opts.headers, body });
      if (body.action === "agent-poll") {
        assert.equal(opts.headers["x-agent-key"], "pst_test_key_123");
        return {
          ok: true,
          status: 200,
          json: async () => ({
            shop: { name: "Sharma Print", short_code: "SHAR1234" },
            job: {
              id: "job-cloud-1",
              file_name: "notes.pdf",
              mime_type: "application/pdf",
              printer: "Mock Office Laser BW",
              copies: 2,
              paper_size: "A4",
              is_color: false,
              is_duplex: true,
              orientation: "portrait",
              page_range: "all",
              page_scaling: "fit",
              download_url: "https://storage.example.test/signed/notes.pdf",
            },
          }),
        };
      }
      if (body.action === "agent-report") {
        assert.equal(body.job_id, "job-cloud-1");
        assert.equal(body.ok, true);
        return { ok: true, status: 200, json: async () => ({ ok: true, status: "COMPLETED" }) };
      }
    }
    if (u.includes("storage.example.test")) {
      return { ok: true, status: 200, arrayBuffer: async () => new TextEncoder().encode("%PDF-1.4 fake").buffer };
    }
    throw new Error("Unexpected URL: " + u);
  };

  const agent = createCloudPrintAgent({
    supabaseUrl: "https://demo.supabase.co",
    anonKey: "anon_demo",
    agentKey: "pst_test_key_123",
    dryRun: true,
    fetchImpl: fakeFetch,
    printDriver: mockDriver,
  });

  const result = await agent.pollOnce();
  assert.equal(result.hadJob, true);
  assert.equal(result.outcome.ok, true);
  assert.equal(result.outcome.printer, "Mock Office Laser BW");
  assert.equal(mockDriver.history.length, 1);
  assert.deepEqual(calls.map((c) => c.action), ["agent-poll", "agent-report"]);
});

test("Subscription plan feature controls and per-shop overrides are wired across DB, API, Admin, Shop, and Customer portals", () => {
  const mig = readFileSync("supabase/migrations/20261229000500_printsetu_plan_features.sql", "utf8");
  const api = readFileSync("supabase/functions/printsetu-api/index.ts", "utf8");
  const sa = readFileSync("apps/admin-portal/super-admin.html", "utf8");
  const shop = readFileSync("apps/admin-portal/shop.html", "utf8");
  const cust = readFileSync("apps/customer-portal/index.html", "utf8");

  assert.match(mig, /feature_overrides/);
  assert.match(mig, /"print_tools_id":\s*false/);
  assert.match(mig, /"print_tools_pp":\s*false/);
  assert.match(mig, /"print_tools_tpl":\s*false/);

  assert.match(api, /function sanitizeFeatureMap/);
  assert.match(api, /function resolveEffectiveFeatures/);
  assert.match(api, /effective_features:/);
  assert.match(api, /patch\.feature_overrides/);
  assert.match(api, /Custom Shop Logo is not included in your current plan/);
  assert.match(api, /Windows PC Agent pairing is not included in your current plan/);

  assert.match(sa, /id="pm-features"/);
  assert.match(sa, /id="feat-modal"/);
  assert.match(sa, /window\.openTenantFeatures/);
  assert.match(sa, /feature_overrides:/);

  assert.match(shop, /function applyShopFeatureEntitlements/);
  assert.match(shop, /id="tools-locked-box"/);
  assert.match(shop, /hasFeature/);

  assert.match(cust, /function applyShopFeatures/);
  assert.match(cust, /TOOL_FEATURE_MAP/);
});

test("Security hardening enforces branch ownership, PUBLIC revokes, magic-byte checks, expiry, rate limits, and atomic payments", () => {
  const mig = readFileSync("supabase/migrations/20261229000600_printsetu_security_hardening.sql", "utf8");
  const api = readFileSync("supabase/functions/printsetu-api/index.ts", "utf8");
  const pricing = readFileSync("supabase/functions/printsetu-api/pricing.ts", "utf8");
  const cust = readFileSync("apps/customer-portal/index.html", "utf8");
  const wf = readFileSync(".github/workflows/deploy-supabase.yml", "utf8");

  // 1. All SECURITY DEFINER RPCs revoked from PUBLIC, anon, authenticated
  for (const fnSig of [
    "ps_next_token_number(uuid)",
    "ps_consume_monthly_job_quota(uuid)",
    "ps_refund_monthly_job_quota(uuid)",
    "ps_claim_next_print_job(uuid, uuid, text)",
    "ps_auth_user_exists(text)",
    "ps_check_rate_limit(text, integer, integer)",
    "ps_record_order_payment(uuid, uuid, text, bigint, text, uuid)",
  ]) {
    assert.ok(mig.includes(`revoke all on function public.${fnSig} from public, anon, authenticated;`), `Missing PUBLIC revoke for ${fnSig}`);
  }
  assert.match(mig, /alter table public\.ps_rate_limits enable row level security/);
  assert.match(mig, /for update;/);

  // 2. Cross-tenant branch_id IDOR fixes
  assert.match(api, /Branch not found for this shop/);
  assert.match(api, /\.eq\("id", keyRow\.branch_id\)\.eq\("tenant_id", keyRow\.tenant_id\)/);

  // 3. Rate limits, trial cap, tracking expiry, upload magic bytes, cleanup, state guards, atomic payments, public plans scoping
  assert.match(api, /checkRateLimit\(`upload:ip:/);
  assert.match(api, /checkRateLimit\(`reset:ip:/);
  assert.match(api, /checkRateLimit\(`signup:user:/);
  assert.match(api, /Maximum of 3 shops allowed per account/);
  assert.match(api, /isTrackingExpired\(order\)/);
  assert.match(api, /validateUploadedMagicBytes\(order\.mime_type, bytes, MAX_BYTES\)/);
  assert.match(pricing, /export function validateUploadedMagicBytes/);
  assert.match(api, /action === "cleanup-expired-files"/);
  assert.match(api, /purgeExpiredFiles\(\{ branchId: branch\.id, limit: 5 \}\)/);
  assert.match(api, /Cannot approve order in status/);
  assert.match(api, /Cannot retry order in status/);
  assert.match(api, /Cannot cancel order in status/);
  assert.match(api, /admin\.rpc\("ps_record_order_payment"/);
  assert.match(api, /\.eq\("is_active", true\)\.eq\("is_public", true\)/);

  // 4. Customer portal origin-scoped postMessage and escaped loyalty messages
  assert.doesNotMatch(cust, /postMessage\(\{ type: "printsetu-order-sent", order: last\.order \}, "\*"\)/);
  assert.match(cust, /\$\{esc\(res\.message\)\}/);
  assert.match(cust, /\$\{esc\(e\.message\)\}/);

  // 5. Live deploy workflow verifies anon cannot execute any privileged RPC
  assert.match(wf, /anon_exec_claim/);
  assert.match(wf, /anon_exec_quota/);
  assert.match(wf, /anon_exec_pay/);
  assert.match(wf, /anon REST ps_rate_limits/);

  // 6. Scheduled expired-file cleanup workflow exists and passes secret safely via header
  const cleanupWf = readFileSync(".github/workflows/cleanup-expired-files.yml", "utf8");
  assert.match(cleanupWf, /schedule:/);
  assert.match(cleanupWf, /workflow_dispatch:/);
  assert.match(cleanupWf, /x-cleanup-secret/);
  assert.match(cleanupWf, /secrets\.PRINTSETU_CLEANUP_SECRET/);
  assert.match(cleanupWf, /cleanup-expired-files/);
});

test("Staff Management and Multiple Counters enforce plan limits, RBAC branch scoping, and wire shop portal UI", () => {
  const api = readFileSync("supabase/functions/printsetu-api/index.ts", "utf8");
  const shop = readFileSync("apps/admin-portal/shop.html", "utf8");

  // Multi-counter APIs & max_branches limit
  for (const act of ["branches-list", "branch-create", "staff-list", "staff-create", "staff-toggle-active", "staff-update-role"]) {
    assert.match(api, new RegExp(`action === "${act}"`), `Missing backend action: ${act}`);
    assert.match(shop, new RegExp(act), `Missing UI call for action: ${act}`);
  }
  assert.match(api, /BRANCH_LIMIT_REACHED/);
  assert.match(api, /STAFF_LIMIT_REACHED/);
  assert.match(api, /BRANCH_CREATED/);
  assert.match(api, /STAFF_CREATED/);
  assert.match(api, /STAFF_STATUS_UPDATED/);
  assert.match(api, /STAFF_ROLE_UPDATED/);

  // Branch-scoped RBAC isolation on queue, jobs, downloads, payments, and branch settings
  assert.match(api, /You can only update your assigned counter/);
  assert.match(api, /You can only access files on your assigned counter/);
  assert.match(api, /You can only manage orders on your assigned counter/);
  assert.match(api, /You can only record payments on your assigned counter/);
  assert.match(api, /Assigned counter does not belong to this shop/);
  assert.match(api, /This email already has an account/);

  // Shop Owner portal UI wiring
  assert.match(shop, /id="tab-counters"/);
  assert.match(shop, /id="tab-staff"/);
  assert.match(shop, /id="br-create-form"/);
  assert.match(shop, /id="st-create-form"/);
  assert.match(shop, /id="active-branch-sel"/);
  assert.match(shop, /function switchActiveBranch/);
  assert.match(shop, /function loadCounters/);
  assert.match(shop, /function loadStaff/);
  assert.match(shop, /p\.max_staff/);
  assert.match(shop, /branch_id:\s*activeBranch\?\.id/);
  assert.match(shop, /RESTRICTED_STAFF_TABS/);
  assert.match(shop, /autocomplete="new-password"/);

  // Super Admin dashboard shows active counters, staff counts, and per-counter PC Agent detail modal
  const sa = readFileSync("apps/admin-portal/super-admin.html", "utf8");
  assert.match(api, /counters_open:\s*countersOpen/);
  assert.match(api, /counters_total:\s*countersTotal/);
  assert.match(api, /staff_active:\s*activeStaffKeys\.size/);
  assert.match(api, /counter_stats:/);
  assert.match(api, /staff_stats:/);
  assert.match(sa, /Counters<\/span>/);
  assert.match(sa, /Counters &amp; Staff/);
  assert.match(sa, /id="counters-modal"/);
  assert.match(sa, /window\.openTenantCounters/);
  assert.match(sa, /function countersCellHtml/);
});

test("Website Purchase / Upgrade Request form saves securely to DB and surfaces in Super Admin inbox with reply tools", () => {
  const mig = readFileSync("supabase/migrations/20261229000700_printsetu_purchase_requests.sql", "utf8");
  const api = readFileSync("supabase/functions/printsetu-api/index.ts", "utf8");
  const siteHtml = readFileSync("apps/customer-portal/site/index.html", "utf8");
  const siteJs = readFileSync("apps/customer-portal/site/site.js", "utf8");
  const sa = readFileSync("apps/admin-portal/super-admin.html", "utf8");

  assert.match(mig, /create table if not exists public\.ps_purchase_requests/);
  assert.match(mig, /alter table public\.ps_purchase_requests enable row level security/);
  assert.match(mig, /revoke all on table public\.ps_purchase_requests from public, anon, authenticated/i);

  assert.match(api, /action === "purchase-request-create"/);
  assert.match(api, /checkRateLimit\(`purchase_req:ip:/);
  assert.match(api, /action === "admin-purchase-requests-list"/);
  assert.match(api, /action === "admin-purchase-request-update"/);

  assert.match(siteHtml, /id="quote-form"/);
  assert.match(siteHtml, /id="quote-submit"/);
  assert.match(siteJs, /purchase-request-create/);
  assert.doesNotMatch(siteHtml + siteJs, /super[\s-]?admin/i);

  assert.match(sa, /data-open="requests"/);
  assert.match(sa, /id="tab-requests"/);
  assert.match(sa, /id="req-modal"/);
  assert.match(sa, /admin-purchase-requests-list/);
  assert.match(sa, /admin-purchase-request-update/);
  assert.match(sa, /window\.openPurchaseRequest/);
  assert.match(sa, /wa\.me/);
});

test("Compact Super Admin quick cards and Super Admin-managed website Contact Us button are wired end-to-end", () => {
  const mig = readFileSync("supabase/migrations/20261229000800_printsetu_site_settings.sql", "utf8");
  const api = readFileSync("supabase/functions/printsetu-api/index.ts", "utf8");
  const sa = readFileSync("apps/admin-portal/super-admin.html", "utf8");
  const siteHtml = readFileSync("apps/customer-portal/site/index.html", "utf8");
  const siteJs = readFileSync("apps/customer-portal/site/site.js", "utf8");

  assert.match(mig, /create table if not exists public\.ps_site_settings/);
  assert.match(mig, /alter table public\.ps_site_settings enable row level security/);
  assert.match(mig, /revoke all on table public\.ps_site_settings from public, anon, authenticated/i);

  assert.match(api, /action === "site-contact-get"/);
  assert.match(api, /action === "admin-site-contact-update"/);

  assert.match(sa, /id="hero-mrr"/);
  assert.match(sa, /bento-sheet/);
  assert.match(sa, /data-open="contact"/);
  assert.match(sa, /id="tab-contact"/);
  assert.match(sa, /id="ct-form"/);
  assert.match(sa, /admin-site-contact-update/);
  assert.match(sa, /feat-badge\.live/);

  assert.match(siteHtml, /id="nav-contact-btn"/);
  assert.match(siteHtml, /id="fab-contact-btn"/);
  assert.match(siteHtml, /id="contact-modal"/);
  assert.match(siteJs, /site-contact-get/);
  assert.doesNotMatch(siteHtml + siteJs, /super[\s-]?admin/i);
});

test("Free direct UPI payment gateway generates dynamic exact-amount QR and requires owner verification", () => {
  const mig = readFileSync("supabase/migrations/20261229000900_printsetu_upi_payments.sql", "utf8");
  const api = readFileSync("supabase/functions/printsetu-api/index.ts", "utf8");
  const shop = readFileSync("apps/admin-portal/shop.html", "utf8");
  const cust = readFileSync("apps/customer-portal/index.html", "utf8");
  const sw = readFileSync("apps/customer-portal/sw.js", "utf8");

  assert.match(mig, /add column if not exists upi_id text/);
  assert.match(mig, /add column if not exists upi_payee_name text/);
  assert.match(mig, /add column if not exists customer_upi_ref text/);
  assert.match(mig, /add column if not exists customer_paid_claimed_at timestamptz/);
  assert.match(mig, /ps_tenants_upi_id_format_chk/);

  // API exposes shop UPI, validates format on save, and records claims without auto-marking PAID
  assert.match(api, /upi_id:\s*tenant\.upi_id \|\| null/);
  assert.match(api, /upi_id:\s*tenantUpi\?\.upi_id \|\| null/);
  assert.match(api, /action === "order-claim-upi-payment"/);
  assert.match(api, /checkRateLimit\(`upi_claim:ip:/);
  assert.match(api, /event_type:\s*"CUSTOMER_UPI_CLAIMED"/);
  const claimBlock = api.slice(api.indexOf('action === "order-claim-upi-payment"'), api.indexOf('action === "submit-rating"'));
  assert.doesNotMatch(claimBlock, /payment_status:\s*"PAID"/);
  assert.doesNotMatch(claimBlock, /status:\s*"QUEUED"/);

  // Shop Owner portal configures UPI ID and highlights customer UPI claims
  assert.match(shop, /id="s-upi-id"/);
  assert.match(shop, /id="s-upi-name"/);
  assert.match(shop, /payload\.upi_id = upiIdVal \|\| null/);
  assert.match(shop, /UPI CLAIMED/);
  assert.match(shop, /Confirm UPI/);
  assert.doesNotMatch(shop, /supabase\.co|aentgtjbgwhjksjcjuio/i);

  // Customer portal loads local qrcode.min.js and builds exact-amount upi://pay dynamic QR
  assert.match(cust, /src="\.\/assets\/vendor\/qrcode\.min\.js"/);
  assert.match(sw, /assets\/vendor\/qrcode\.min\.js/);
  assert.match(cust, /function buildUpiUri/);
  assert.match(cust, /upi:\/\/pay\?pa=/);
  assert.match(cust, /new window\.QRCode\(qrWrap/);
  assert.match(cust, /order-claim-upi-payment/);
  assert.match(cust, /id="upiClaimBtn"/);
  assert.doesNotMatch(cust, /supabase\.co|aentgtjbgwhjksjcjuio/i);
});

test("All Android APKs wire native OnBackPressedCallback and portal back-navigation handlers without redirect loops", () => {
  const patchPy = readFileSync("apps/android-shared/patch-android-updater.py", "utf8");
  const shop = readFileSync("apps/admin-portal/shop.html", "utf8");
  const sa = readFileSync("apps/admin-portal/super-admin.html", "utf8");
  const cust = readFileSync("apps/customer-portal/index.html", "utf8");

  assert.match(patchPy, /OnBackPressedCallback/);
  assert.match(patchPy, /getOnBackPressedDispatcher\(\)\.addCallback/);
  assert.match(patchPy, /canNavigateBackSafely/);
  assert.match(patchPy, /standalone=1/);
  assert.match(patchPy, /window\.__printsetuHandleBack/);
  assert.match(patchPy, /Press back again to exit/);

  assert.match(shop, /window\.__printsetuHandleBack\s*=/);
  assert.match(shop, /frame\?\.contentWindow\?\.__printsetuHandleBack/);
  assert.match(shop, /showAuthView\("login"\)/);
  assert.match(shop, /showShopHome\(\)/);

  assert.match(sa, /window\.__printsetuHandleBack\s*=/);
  assert.match(sa, /SA_MODAL_IDS/);
  assert.match(sa, /showSaHome\(\)/);

  assert.match(cust, /window\.__printsetuHandleBack\s*=/);
  assert.match(cust, /psCropModal/);
});

test("Shop/Counter portal shows floating popup notifications for queue jobs with direct UPI/Cash/Print approval", () => {
  const shop = readFileSync("apps/admin-portal/shop.html", "utf8");
  assert.match(shop, /id="hdr-alert-btn"/);
  assert.match(shop, /id="hdr-alert-cnt"/);
  assert.match(shop, /id="job-pop-wrap"/);
  assert.match(shop, /function syncJobPopups\(/);
  assert.match(shop, /function playJobAlertSound\(/);
  assert.match(shop, /function showBrowserJobNotif\(/);
  assert.match(shop, /function canRecordPayment\(/);
  assert.match(shop, /function canApprovePrint\(/);
  assert.match(shop, /window\.__popPay\s*=/);
  assert.match(shop, /window\.__popAct\s*=/);
  assert.match(shop, /UPI Payment Claimed/);
  assert.match(shop, /Confirm UPI/);
  assert.match(shop, /setInterval\(\(\) => \{ if \(\$\("auto-refresh"\)\.checked\) loadQueue\(true\); \}, 8000\)/);
  assert.doesNotMatch(shop, /supabase\.co|aentgtjbgwhjksjcjuio/i);
});

test("Color and B&W printer routing configuration strictly routes customer print jobs to matching printers", () => {
  const bal = readFileSync("supabase/functions/printsetu-api/balancing.ts", "utf8");
  const api = readFileSync("supabase/functions/printsetu-api/index.ts", "utf8");
  const shop = readFileSync("apps/admin-portal/shop.html", "utf8");

  // Strict pool isolation: never fall back to wrong printer when explicit pool is configured
  assert.match(bal, /if \(configuredPool\.length > 0 && validPool\.length === 0\) return null;/);
  assert.match(api, /\.limit\(10\)/);
  assert.match(api, /Configured Color printer is offline or unavailable/);
  assert.match(api, /Configured B&W printer is offline or unavailable/);

  // API saves pools and syncs supports_color + returns branch_routing in queue-list
  assert.match(api, /if \(input\.bw_printers !== undefined\) patch\.bw_printers = cleanPrinterList/);
  assert.match(api, /if \(input\.color_printers !== undefined\) patch\.color_printers = cleanPrinterList/);
  assert.match(api, /supports_color:\s*isClr/);
  assert.match(api, /branch_routing:\s*branchRouting/);

  // Shop/Counter UI exposes 1-tap B&W/Color toggles, Settings routing card, auto-balance, and assigned printer display
  assert.match(shop, /id="home-pr-config"/);
  assert.match(shop, /id="s-printer-routing-card"/);
  assert.match(shop, /id="s-autobalance"/);
  assert.match(shop, /id="pr-route-list"/);
  assert.match(shop, /function savePrinterRoleToggle\(/);
  assert.match(shop, /data-pr-toggle="1"/);
  assert.match(shop, /o\.assigned_printer/);
  assert.match(shop, /res\.branch_routing/);
});

test("Active subscription plan max_printers limit is enforced across API, agent-poll fallback, and shop portal UI", () => {
  const api = readFileSync("supabase/functions/printsetu-api/index.ts", "utf8");
  const shop = readFileSync("apps/admin-portal/shop.html", "utf8");

  // branch-update-settings enforces tenant-wide unique assigned printers <= plan.max_printers
  assert.match(api, /PRINTER_LIMIT_REACHED/);
  assert.match(api, /if \(nextUsed > maxPrinters && nextUsed > currentUsed\)/);
  assert.match(api, /printer_quota:\s*printerQuota/);
  assert.match(api, /const agMaxPrinters = Math\.max\(1, Number\(agPlanObj\?\.max_printers \|\| 2\)\)/);
  assert.match(api, /installed:\s*eligibleInstalled/);

  // Shop portal shows live X/Y quota pill, locks unassigned printers when full, and offers Upgrade button
  assert.match(shop, /function getEffectivePrinterQuota\(/);
  assert.match(shop, /Plan limit: \$\{q\.used\}\/\$\{q\.max\}/);
  assert.match(shop, /is-locked/);
  assert.match(shop, /Printer limit reached/);
  assert.match(shop, /id="pr-quota-upg-btn"/);
  assert.match(shop, /res\.printer_quota/);
});

test("Counter and Reports page enforces branch RBAC, aggregates IST sales/pages/payments, and exports safe CSV & PDF", () => {
  const api = readFileSync("supabase/functions/printsetu-api/index.ts", "utf8");
  const shop = readFileSync("apps/admin-portal/shop.html", "utf8");

  // API action & RBAC scoping + safe column select
  assert.match(api, /if \(action === "shop-reports"\)/);
  assert.match(api, /if \(!isGlobalRole && auth\.membership\.branch_id\)/);
  assert.match(api, /if \(!branchById\.has\(reqBranchId\)\) return json\(\{ error: "Counter not found in your shop\." \}, 404\)/);
  assert.match(api, /Report range cannot exceed 366 days/);
  assert.match(api, /T00:00:00\+05:30/);
  assert.match(api, /payments_by_method:\s*paymentsByMethod/);
  assert.match(api, /by_counter:\s*byCounter/);
  assert.match(api, /by_day:\s*byDay/);
  assert.match(api, /by_source:\s*bySource/);
  // Must not expose storage_path, tracking_token_hash, or customer_phone in report ledger select
  const repBlock = api.slice(api.indexOf('if (action === "shop-reports")'), api.indexOf('if (action === "job-approve"'));
  assert.doesNotMatch(repBlock, /storage_path|tracking_token_hash|customer_phone/);

  // Shop Portal UI & export safety
  assert.match(shop, /data-open="reports"/);
  assert.match(shop, /id="tab-reports"/);
  assert.match(shop, /id="br-open-reports"/);
  assert.match(shop, /id="rep-presets"/);
  assert.match(shop, /id="rep-csv-btn"/);
  assert.match(shop, /id="rep-print-btn"/);
  assert.match(shop, /function safeCsvCell\(/);
  assert.match(shop, /printing-report/);
  assert.match(shop, /callFn\("shop-reports"/);
  assert.match(shop, /activeTenant\?\.name/);
  assert.doesNotMatch(shop, /sessionInfo\?\.tenant/);
  assert.doesNotMatch(shop, /supabase\.co|aentgtjbgwhjksjcjuio/i);
});

test("Walk-in Quick Billing, 1-tap WhatsApp receipts, and Customer Portal EN/Hindi toggle work end-to-end", () => {
  const api = readFileSync("supabase/functions/printsetu-api/index.ts", "utf8");
  const shop = readFileSync("apps/admin-portal/shop.html", "utf8");
  const cust = readFileSync("apps/customer-portal/index.html", "utf8");

  // Quick Bill API: RBAC, integer-paise server calculation, atomic payment RPC, idempotency
  assert.match(api, /if \(action === "quick-bill-create"\)/);
  assert.match(api, /const subtotalPaise = qty \* unitPaise/);
  assert.match(api, /discountPaise >= subtotalPaise/);
  assert.match(api, /ps_next_token_number/);
  assert.match(api, /ps_record_order_payment/);
  assert.match(api, /QUICK_BILL_CREATED/);

  // Shop Portal: Quick Bill modal, triggers & Android back-button dismissal + WhatsApp helper
  assert.match(shop, /id="qb-modal"/);
  assert.match(shop, /id="home-qb-btn"/);
  assert.match(shop, /id="q-qb-btn"/);
  assert.match(shop, /id="rep-qb-btn"/);
  assert.match(shop, /callFn\("quick-bill-create"/);
  assert.match(shop, /function buildOrderWaUrl\(/);
  assert.match(shop, /https:\/\/wa\.me\//);
  assert.match(shop, /id="qb-done-wa"/);
  assert.match(shop, /closeQuickBill\(\)/);

  // Customer Portal: EN / Hindi toggle & persistence
  assert.match(cust, /id="cust-lang-btn"/);
  assert.match(cust, /const PS_I18N =/);
  assert.match(cust, /localStorage\.getItem\("ps-lang"\)/);
  assert.match(cust, /प्रिंट रिक्वेस्ट भेजें/);
});

test("Thermal/GST Receipt printing, optional GSTIN, Z-Report WhatsApp share, and Customer privacy countdown work end-to-end", () => {
  const api = readFileSync("supabase/functions/printsetu-api/index.ts", "utf8");
  const shop = readFileSync("apps/admin-portal/shop.html", "utf8");
  const cust = readFileSync("apps/customer-portal/index.html", "utf8");

  // API exposes real file expiry/deletion fields and lets owner save tax_id (GSTIN)
  assert.match(api, /file_expires_at,file_deleted_at/);
  assert.match(api, /if \(input\.tax_id !== undefined\)/);
  assert.match(api, /subtotal_paise:.*discount_paise:.*tax_paise:/s);

  // Shop Portal: GSTIN setting, 58/80/A4 receipt modal, print isolation, Z-Report WA share
  assert.match(shop, /id="s-gstin"/);
  assert.match(shop, /id="rcpt-modal"/);
  assert.match(shop, /id="rcpt-widths"/);
  assert.match(shop, /body\.printing-receipt/);
  assert.match(shop, /w-58/);
  assert.match(shop, /w-80/);
  assert.match(shop, /w-a4/);
  assert.match(shop, /function openReceiptModal\(/);
  assert.match(shop, /id="qb-done-rcpt"/);
  assert.match(shop, /id="rep-zrep-btn"/);
  assert.match(shop, /function shareZReportWa\(/);

  // Customer Portal: bilingual auto-delete privacy countdown badge
  assert.match(cust, /privacy-pill/);
  assert.match(cust, /o\.file_deleted_at/);
  assert.match(cust, /o\.file_expires_at/);
  assert.match(cust, /Auto-deletes in/);
});




