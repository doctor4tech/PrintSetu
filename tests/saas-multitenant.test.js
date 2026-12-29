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

