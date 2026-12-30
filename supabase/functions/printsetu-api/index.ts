// PrintSetu Multi-Tenant QR-se-Print SaaS — Supabase Edge Function
// Deploy ONLY to a dedicated standalone PrintSetu Supabase project.
// Required secrets: SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY
// Optional secret:  PRINTSETU_PAYMENT_WEBHOOK_SECRET

import { createClient } from "npm:@supabase/supabase-js@2.49.1";
import { calculateTrustedPrice, countPdfOrImagePages, DEFAULT_RATES_PAISE, validateUploadedMagicBytes } from "./pricing.ts";
import { choosePrinterForJob } from "./balancing.ts";

const BUCKET = "printsetu-files";
const MAX_BYTES = 50 * 1024 * 1024;
const ALLOWED_MIME = new Set([
  "application/pdf",
  "image/jpeg",
  "image/png",
  "image/webp",
  "text/plain",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-powerpoint",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
]);

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "authorization, x-client-info, apikey, content-type, x-agent-key, x-printsetu-signature",
  "access-control-allow-methods": "POST, OPTIONS",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

async function sha256Hex(value: string): Promise<string> {
  const data = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function randomToken(prefix: string): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return prefix + [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function shortCode(name: string): string {
  const clean = name.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 4).padEnd(4, "P");
  const bytes = new Uint8Array(3);
  crypto.getRandomValues(bytes);
  const suffix = [...bytes].map((b) => "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"[b % 32]).join("");
  return (clean + suffix).slice(0, 8);
}

async function verifyHmacSha256(raw: string, sigHeader: string, secret: string): Promise<boolean> {
  if (!secret || !sigHeader) return false;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(raw));
  const expected = [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, "0")).join("");
  const given = sigHeader.replace(/^sha256=/i, "").trim().toLowerCase();
  if (expected.length !== given.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ given.charCodeAt(i);
  return diff === 0;
}

function isSubscriptionActive(tenant: Record<string, unknown>): { ok: boolean; reason?: string } {
  const status = String(tenant.status || "");
  if (status === "TRIAL") {
    if (tenant.trial_ends_at && Date.parse(String(tenant.trial_ends_at)) <= Date.now()) {
      return { ok: false, reason: "Shop trial has expired. Please renew subscription." };
    }
    return { ok: true };
  }
  if (status === "ACTIVE") {
    if (tenant.subscription_ends_at && Date.parse(String(tenant.subscription_ends_at)) <= Date.now()) {
      return { ok: false, reason: "Shop subscription has expired. Please renew." };
    }
    return { ok: true };
  }
  return { ok: false, reason: `Shop subscription is ${status}.` };
}

function safeFileName(raw: string): string {
  return String(raw || "document.pdf").replace(/[^a-zA-Z0-9._\- ]/g, "_").slice(0, 120) || "document.pdf";
}

const VIRTUAL_PRINTER_RE = /(?:^fax(?:\s*\(copy\s*\d+\))?$|\bmicrosoft print to pdf\b|\bmicrosoft xps document writer\b|\bxps document writer\b|\bsend to onenote\b|\bonenote(?:\s*\(desktop\)|\s*for windows(?:\s*\d+)?|\s*\d+)?\b|\bmicrosoft shared fax\b|\bpc[-\s]?fax\b|\blan[-\s]?fax\b|\badobe pdf\b|\bfoxit.*pdf\b|\bcutepdf\b|\bpdfcreator\b|\bbullzip\b|\bdopdf\b|\bprimopdf\b|\bnitro pdf\b|\banydesk printer\b|\bteamviewer printer\b|\bsnagit\b|\bwebex document loader\b|\bevernote\b|\bpdf writer\b|\bpdf printer\b|\bvirtual printer\b)/i;
function isVirtualPrinter(name: unknown): boolean {
  return VIRTUAL_PRINTER_RE.test(String(name || "").trim());
}

const FEATURE_KEYS = [
  "live_queue",
  "qr_poster",
  "print_tools_doc",
  "print_tools_id",
  "print_tools_pp",
  "print_tools_tpl",
  "print_tools_pdf",
  "pc_agent",
  "custom_branding",
  "loyalty",
] as const;

const DEFAULT_FEATURES: Record<string, boolean> = {
  live_queue: true,
  qr_poster: true,
  print_tools_doc: true,
  print_tools_id: true,
  print_tools_pp: true,
  print_tools_tpl: true,
  print_tools_pdf: true,
  pc_agent: true,
  custom_branding: true,
  loyalty: false,
};

function sanitizeFeatureMap(raw: unknown): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  const obj = raw as Record<string, unknown>;
  for (const k of FEATURE_KEYS) {
    if (typeof obj[k] === "boolean") out[k] = obj[k] as boolean;
  }
  return out;
}

function resolveEffectiveFeatures(planFeatures: unknown, tenantOverrides: unknown): Record<string, boolean> {
  const merged: Record<string, boolean> = { ...DEFAULT_FEATURES };
  const pf = sanitizeFeatureMap(planFeatures);
  const to = sanitizeFeatureMap(tenantOverrides);
  for (const [k, v] of Object.entries(pf)) merged[k] = v;
  for (const [k, v] of Object.entries(to)) merged[k] = v;
  return merged;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "POST") return json({ error: "POST required." }, 405);

  const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  const webhookSecret = Deno.env.get("PRINTSETU_PAYMENT_WEBHOOK_SECRET") || "";
  const cleanupSecret = Deno.env.get("PRINTSETU_CLEANUP_SECRET") || "";
  if (!supabaseUrl || !serviceKey) return json({ error: "Server not configured." }, 500);

  const admin = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });

  const clientIp = (
    req.headers.get("cf-connecting-ip") ||
    (req.headers.get("x-forwarded-for") || "").split(",")[0] ||
    req.headers.get("x-real-ip") ||
    "unknown"
  ).trim().slice(0, 64);

  async function checkRateLimit(bucket: string, max: number, windowSeconds: number) {
    const { data, error } = await admin.rpc("ps_check_rate_limit", {
      p_bucket: bucket,
      p_max: max,
      p_window_seconds: windowSeconds,
    });
    if (error) {
      // Fail open only if migration isn't applied yet, never crash legitimate traffic
      console.error("rate limit check error:", error.message);
      return { allowed: true };
    }
    return (data || { allowed: true }) as { allowed: boolean; retry_after_seconds?: number };
  }

  function isTrackingExpired(order: { tracking_expires_at?: string | null }): boolean {
    if (!order?.tracking_expires_at) return false;
    const expMs = Date.parse(String(order.tracking_expires_at));
    return Number.isFinite(expMs) && expMs <= Date.now();
  }

  async function purgeExpiredFiles(opts: { branchId?: string; limit?: number } = {}) {
    const nowIso = new Date().toISOString();
    const limit = Math.max(1, Math.min(200, opts.limit ?? 50));
    let q = admin
      .from("ps_orders")
      .select("id,storage_path")
      .is("file_deleted_at", null)
      .not("storage_path", "is", null)
      .not("file_expires_at", "is", null)
      .lte("file_expires_at", nowIso)
      .limit(limit);
    if (opts.branchId) q = q.eq("branch_id", opts.branchId);
    const { data: expired } = await q;

    const abandonedCutoff = new Date(Date.now() - 2 * 3600000).toISOString();
    let aq = admin
      .from("ps_orders")
      .select("id,storage_path")
      .eq("status", "UPLOADED")
      .is("file_deleted_at", null)
      .not("storage_path", "is", null)
      .lte("created_at", abandonedCutoff)
      .limit(Math.max(1, Math.min(50, limit)));
    if (opts.branchId) aq = aq.eq("branch_id", opts.branchId);
    const { data: abandoned } = await aq;

    const targets = [...(expired || []), ...(abandoned || [])];
    const seenIds = new Set<string>();
    const uniqueTargets = targets.filter((t) => {
      if (!t?.id || !t?.storage_path || seenIds.has(t.id)) return false;
      seenIds.add(t.id);
      return true;
    });
    if (!uniqueTargets.length) return 0;

    const paths = uniqueTargets.map((t) => String(t.storage_path));
    await admin.storage.from(BUCKET).remove(paths).catch(() => {});
    const ids = uniqueTargets.map((t) => String(t.id));
    await admin.from("ps_orders").update({ file_deleted_at: nowIso }).in("id", ids);
    return uniqueTargets.length;
  }

  const rawBody = await req.text();
  let input: Record<string, unknown> = {};
  try {
    input = rawBody ? JSON.parse(rawBody) : {};
  } catch {
    return json({ error: "Invalid JSON body." }, 400);
  }
  const action = String(input.action || "");

  async function audit(tenantId: string | null, actorUserId: string | null, act: string, targetType: string, targetId: string | null, newValue: unknown, reason?: string) {
    const { data: prev } = await admin.from("ps_audit_logs").select("entry_hash").order("seq", { ascending: false }).limit(1).maybeSingle();
    const prevHash = prev?.entry_hash || "GENESIS";
    const entryHash = await sha256Hex(JSON.stringify([prevHash, tenantId, actorUserId, act, targetType, targetId, newValue, reason || null]));
    await admin.from("ps_audit_logs").insert({
      tenant_id: tenantId, actor_user_id: actorUserId, action: act,
      target_type: targetType, target_id: targetId, new_value: newValue,
      reason: reason || null, prev_hash: prevHash, entry_hash: entryHash,
    });
  }

  // Zero-PII Realtime Broadcast via Supabase REST API (no RLS loosening on ps_orders).
  async function broadcastRealtime(messages: Array<{ topic: string; event: string; payload: Record<string, unknown> }>) {
    if (!messages.length) return;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2500);
    try {
      await fetch(`${supabaseUrl}/realtime/v1/api/broadcast`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "apikey": serviceKey,
          "authorization": `Bearer ${serviceKey}`,
        },
        body: JSON.stringify({ messages }),
        signal: controller.signal,
      });
    } catch {
      // Non-fatal: clients gracefully fall back to polling.
    } finally {
      clearTimeout(timer);
    }
  }

  function notifyOrderUpdate(opts: {
    tenantId?: string | null;
    branchId?: string | null;
    orderId?: string | null;
    trackingHash?: string | null;
    ev: string;
    status?: string | null;
    paymentStatus?: string | null;
  }) {
    const t = Date.now();
    const messages: Array<{ topic: string; event: string; payload: Record<string, unknown> }> = [];
    if (opts.tenantId) {
      messages.push({
        topic: `ps_shop_${String(opts.tenantId)}`,
        event: "order_update",
        payload: {
          t,
          ev: opts.ev,
          branch_id: opts.branchId || null,
          order_id: opts.orderId || null,
          status: opts.status || null,
          payment_status: opts.paymentStatus || null,
        },
      });
    }
    if (opts.trackingHash && String(opts.trackingHash).length >= 32) {
      messages.push({
        topic: `ps_track_${String(opts.trackingHash).slice(0, 32)}`,
        event: "order_update",
        payload: {
          t,
          ev: opts.ev,
          status: opts.status || null,
          payment_status: opts.paymentStatus || null,
        },
      });
    }
    if (!messages.length) return;
    const p = broadcastRealtime(messages);
    const ert = (globalThis as { EdgeRuntime?: { waitUntil?: (pr: Promise<unknown>) => void } }).EdgeRuntime;
    if (ert?.waitUntil) {
      try { ert.waitUntil(p); return; } catch { /* fall through */ }
    }
    return p;
  }

  async function getAuthUser() {
    const auth = req.headers.get("authorization") || "";
    const jwt = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
    if (!jwt) return null;
    const { data, error } = await admin.auth.getUser(jwt);
    if (error || !data.user) return null;
    return data.user;
  }

  async function requirePlatformAdmin(allowSupport = false) {
    const user = await getAuthUser();
    if (!user) return { error: json({ error: "Authentication required." }, 401) };
    const { data: pa } = await admin
      .from("ps_platform_admins")
      .select("*")
      .eq("user_id", user.id)
      .eq("is_active", true)
      .maybeSingle();
    if (!pa) return { error: json({ error: "Platform Super Admin access required." }, 403) };
    if (!allowSupport && pa.role_code !== "PLATFORM_ADMIN") {
      return { error: json({ error: "Super Admin role required." }, 403) };
    }
    return { user, platformAdmin: pa };
  }

  async function requireTenantMember(tenantId?: string, allowedRoles?: string[]) {
    const user = await getAuthUser();
    if (!user) return { error: json({ error: "Authentication required." }, 401) };
    let q = admin.from("ps_tenant_users").select("*").eq("user_id", user.id).eq("is_active", true);
    if (tenantId) q = q.eq("tenant_id", tenantId);
    const { data: rows } = await q;
    if (!rows?.length) return { error: json({ error: "No active shop membership found." }, 403) };
    const membership = allowedRoles ? rows.find((r) => allowedRoles.includes(r.role_code)) : rows[0];
    if (!membership) return { error: json({ error: "Insufficient shop permissions." }, 403) };
    return { user, membership, allMemberships: rows };
  }

  async function requireAgentKey() {
    const rawKey = (req.headers.get("x-agent-key") || "").trim();
    if (!rawKey.startsWith("pst_")) return { error: json({ error: "Valid x-agent-key required." }, 401) };
    const keyHash = await sha256Hex(rawKey);
    const { data: keyRow } = await admin
      .from("ps_agent_keys")
      .select("*")
      .eq("key_hash", keyHash)
      .is("revoked_at", null)
      .maybeSingle();
    if (!keyRow) return { error: json({ error: "Invalid or revoked agent key." }, 401) };
    return { keyRow };
  }

  try {
    // ─────────────────────────────────────────────────────────────────────────
    // 1. PUBLIC CUSTOMER QR-SE-PRINT FLOW (customer's own 4G/5G internet!)
    // ─────────────────────────────────────────────────────────────────────────
    if (action === "shop-info") {
      const code = String(input.short_code || "").trim().toUpperCase();
      if (!code) return json({ error: "Shop QR short_code is required." }, 400);
      const { data: branch } = await admin.from("ps_branches").select("*").eq("short_code", code).maybeSingle();
      if (!branch) return json({ error: "Print shop counter not found." }, 404);
      const { data: tenant } = await admin.from("ps_tenants")
        .select("id,name,slug,status,plan_id,trial_ends_at,subscription_ends_at,brand_color,logo_path,address,contact_phone,loyalty_enabled,currency,upi_id,upi_payee_name,feature_overrides,ps_plans(features)")
        .eq("id", branch.tenant_id).single();
      if (!tenant) return json({ error: "Shop not found." }, 404);
      const sub = isSubscriptionActive(tenant);
      const planObj = (tenant as Record<string, unknown>).ps_plans as { features?: unknown } | null;
      const effectiveFeatures = resolveEffectiveFeatures(planObj?.features, (tenant as Record<string, unknown>).feature_overrides);
      const { data: services } = await admin.from("ps_extra_services").select("service_key,label,price_paise,price_unit").eq("branch_id", branch.id).eq("enabled", true).order("sort_order");
      return json({
        shop: {
          name: tenant.name,
          brand_color: tenant.brand_color,
          logo_url: effectiveFeatures.custom_branding ? (tenant.logo_path || null) : null,
          address: tenant.address,
          contact_phone: tenant.contact_phone,
          loyalty_enabled: Boolean(tenant.loyalty_enabled) && Boolean(effectiveFeatures.loyalty),
          currency: tenant.currency,
          upi_id: tenant.upi_id || null,
          upi_payee_name: tenant.upi_payee_name || tenant.name || null,
          accepting_orders: sub.ok && branch.is_open,
          closed_reason: !sub.ok ? sub.reason : !branch.is_open ? "This counter is currently closed." : null,
        },
        features: effectiveFeatures,
        branch: { id: branch.id, short_code: branch.short_code, name: branch.name, is_open: branch.is_open, default_expire_minutes: branch.default_expire_minutes },
        pricing: { rates_paise: branch.pricing_config?.rates_paise || DEFAULT_RATES_PAISE, tax_rate_bps: branch.pricing_config?.tax_rate_bps || 0, minimum_order_paise: branch.pricing_config?.minimum_order_paise || 0 },
        services: services || [],
      });
    }

    if (action === "shop-request-password-reset") {
      const email = String(input.email || "").trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return json({ error: "Please enter a valid email address." }, 400);
      }
      const ipRl = await checkRateLimit(`reset:ip:${clientIp}`, 5, 900);
      if (!ipRl.allowed) return json({ error: "Too many reset requests. Please try again shortly." }, 429);
      const emRl = await checkRateLimit(`reset:email:${await sha256Hex(email)}`, 3, 900);
      if (!emRl.allowed) return json({ error: "Reset link already sent recently. Check your inbox or wait 15 minutes." }, 429);

      const { data: exists, error: exErr } = await admin.rpc("ps_auth_user_exists", { p_email: email });
      if (exErr) return json({ error: "Could not verify account right now: " + exErr.message }, 500);
      if (!exists) {
        return json({ error: "Account not found. Please check your email or register a shop first." }, 404);
      }

      const defaultRedirect = "https://doctor4tech.github.io/PrintSetu/admin/shop.html";
      const reqRedirect = String(input.redirect_to || "").trim();
      const redirectTo = reqRedirect.startsWith("https://doctor4tech.github.io/PrintSetu/") ? reqRedirect : defaultRedirect;
      const recoverKey = req.headers.get("apikey") || Deno.env.get("SUPABASE_ANON_KEY") || serviceKey;

      const recRes = await fetch(`${supabaseUrl}/auth/v1/recover?redirect_to=${encodeURIComponent(redirectTo)}`, {
        method: "POST",
        headers: { "content-type": "application/json", apikey: recoverKey },
        body: JSON.stringify({ email, redirect_to: redirectTo }),
      });
      const recData = await recRes.json().catch(() => ({}));
      if (!recRes.ok) {
        const msg = recData.error_description || recData.msg || recData.error || `Could not send reset email (HTTP ${recRes.status})`;
        return json({ error: msg }, recRes.status >= 400 && recRes.status < 600 ? recRes.status : 502);
      }
      return json({
        ok: true,
        message: `Password reset link sent to ${email}. Please check your inbox (and Spam folder).`,
      });
    }

    if (action === "estimate-price") {
      const code = String(input.short_code || "").trim().toUpperCase();
      const { data: branch } = await admin.from("ps_branches").select("id,pricing_config").eq("short_code", code).maybeSingle();
      if (!branch) return json({ error: "Counter not found." }, 404);
      const keys = Array.isArray(input.service_keys) ? input.service_keys.map(String) : [];
      const { data: svcs } = keys.length
        ? await admin.from("ps_extra_services").select("service_key,label,price_paise,price_unit").eq("branch_id", branch.id).eq("enabled", true).in("service_key", keys)
        : { data: [] };
      const estimate = calculateTrustedPrice({
        paperSize: String(input.paper_size || "A4"),
        isColor: Boolean(input.is_color),
        isDuplex: Boolean(input.is_duplex),
        copies: Number(input.copies) || 1,
        pageCount: Number(input.page_count) || 1,
        pricingConfig: branch.pricing_config || {},
        extraServices: (svcs || []) as never,
      });
      return json({ estimate });
    }

    if (action === "create-upload") {
      const code = String(input.short_code || "").trim().toUpperCase();
      const ipRl = await checkRateLimit(`upload:ip:${clientIp}`, 30, 600);
      if (!ipRl.allowed) return json({ error: "Too many uploads from this network. Please wait a few minutes." }, 429);
      const { data: branch } = await admin.from("ps_branches").select("*").eq("short_code", code).maybeSingle();
      if (!branch) return json({ error: "Print shop counter not found." }, 404);
      if (!branch.is_open) return json({ error: "This counter is currently closed." }, 403);
      const brRl = await checkRateLimit(`upload:branch:${branch.id}`, 60, 600);
      if (!brRl.allowed) return json({ error: "This counter is busy right now. Please try again in a few minutes." }, 429);

      const { data: tenant } = await admin.from("ps_tenants").select("*").eq("id", branch.tenant_id).single();
      if (!tenant) return json({ error: "Shop not found." }, 404);
      const sub = isSubscriptionActive(tenant);
      if (!sub.ok) return json({ error: sub.reason }, 402);

      const idempKey = input.idempotency_key ? String(input.idempotency_key).slice(0, 100) : null;
      if (idempKey) {
        const { data: dup } = await admin.from("ps_orders").select("id,token_number,status,total_paise,pricing_snapshot").eq("branch_id", branch.id).eq("idempotency_key", idempKey).maybeSingle();
        if (dup) return json({ already_submitted: true, order: dup });
      }

      const mimeType = String(input.mime_type || "").toLowerCase();
      const byteSize = Number(input.byte_size || 0);
      if (!ALLOWED_MIME.has(mimeType)) return json({ error: "Unsupported file type." }, 415);
      if (!Number.isSafeInteger(byteSize) || byteSize < 1 || byteSize > MAX_BYTES) return json({ error: "File size must be between 1 byte and 50 MB." }, 413);

      // Atomic tenant monthly quota check & increment
      const { data: quota } = await admin.rpc("ps_consume_monthly_job_quota", { p_tenant_id: tenant.id });
      if (!quota?.allowed) {
        return json({ error: "This shop has reached its plan limit or subscription is inactive.", code: quota?.reason }, 402);
      }

      const orderId = crypto.randomUUID();
      const rawName = safeFileName(String(input.file_name || "document.pdf"));
      const storagePath = `${tenant.id}/${branch.id}/${orderId}-${rawName}`;
      const trackingToken = randomToken("trk_");
      const trackingHash = await sha256Hex(trackingToken);
      const { data: tokenNo } = await admin.rpc("ps_next_token_number", { p_branch_id: branch.id });
      const rawExpire = input.expire_minutes !== undefined && input.expire_minutes !== "" ? Number(input.expire_minutes) : NaN;
      const expireMinutes = Number.isFinite(rawExpire) ? Math.max(0, Math.min(43200, Math.floor(rawExpire))) : branch.default_expire_minutes;
      const fileExpiresAt = expireMinutes > 0 ? new Date(Date.now() + expireMinutes * 60000).toISOString() : null;

      const { data: uploadData, error: upErr } = await admin.storage.from(BUCKET).createSignedUploadUrl(storagePath);
      if (upErr || !uploadData) {
        await admin.rpc("ps_refund_monthly_job_quota", { p_tenant_id: tenant.id });
        return json({ error: "Could not prepare private upload URL." }, 500);
      }

      const { error: insErr } = await admin.from("ps_orders").insert({
        id: orderId, tenant_id: tenant.id, branch_id: branch.id,
        token_number: tokenNo, tracking_token_hash: trackingHash,
        tracking_expires_at: new Date(Date.now() + 72 * 3600000).toISOString(),
        idempotency_key: idempKey, source_type: "CUSTOMER_UPLOAD",
        customer_name: input.customer_name ? String(input.customer_name).slice(0, 80) : null,
        customer_phone: input.customer_phone ? String(input.customer_phone).slice(0, 20) : null,
        status: "UPLOADED", payment_status: "UNPAID",
        file_name: rawName, mime_type: mimeType, byte_size: byteSize,
        storage_path: storagePath, file_expires_at: fileExpiresAt,
        is_color: Boolean(input.is_color), is_duplex: Boolean(input.is_duplex),
        copies: Math.max(1, Math.min(500, Number(input.copies) || 1)),
        paper_size: String(input.paper_size || "A4").toUpperCase(),
        orientation: input.orientation === "landscape" ? "landscape" : "portrait",
        page_range: String(input.page_range || "all").slice(0, 60),
        page_scaling: ["actual", "fit", "shrink", "custom"].includes(String(input.page_scaling)) ? String(input.page_scaling) : "fit",
        custom_scale_percent: input.custom_scale_percent ? Math.max(10, Math.min(400, Number(input.custom_scale_percent))) : null,
        service_keys: Array.isArray(input.service_keys) ? input.service_keys.map(String) : [],
        note: input.note ? String(input.note).slice(0, 300) : null,
      });
      if (insErr) {
        await admin.rpc("ps_refund_monthly_job_quota", { p_tenant_id: tenant.id });
        return json({ error: insErr.message }, 500);
      }

      return json({
        order_id: orderId,
        token_number: tokenNo,
        tracking_token: trackingToken,
        upload_path: storagePath,
        upload_token: uploadData.token,
        signed_url: uploadData.signedUrl,
      }, 201);
    }

    if (action === "finalize-upload") {
      const orderId = String(input.order_id || "");
      const trackingToken = String(input.tracking_token || "");
      const hash = await sha256Hex(trackingToken);
      const { data: order } = await admin.from("ps_orders").select("*").eq("id", orderId).eq("tracking_token_hash", hash).maybeSingle();
      if (!order) return json({ error: "Order not found or invalid token." }, 404);
      if (isTrackingExpired(order)) return json({ error: "Upload token expired. Please submit again." }, 410);
      if (order.status !== "UPLOADED") return json({ already_finalized: true, order: { id: order.id, token_number: order.token_number, status: order.status, total_paise: order.total_paise } });

      const { data: branch } = await admin.from("ps_branches").select("*").eq("id", order.branch_id).single();
      const { data: fileBlob, error: dlErr } = await admin.storage.from(BUCKET).download(order.storage_path);
      if (dlErr || !fileBlob) return json({ error: "File upload not found in storage yet." }, 400);

      if (fileBlob.size < 1 || fileBlob.size > MAX_BYTES) {
        await admin.storage.from(BUCKET).remove([order.storage_path]).catch(() => {});
        await admin.from("ps_orders").update({ status: "FAILED", file_deleted_at: new Date().toISOString(), last_error: "Uploaded file size invalid." }).eq("id", order.id);
        await admin.rpc("ps_refund_monthly_job_quota", { p_tenant_id: order.tenant_id });
        return json({ error: "Uploaded file size must be between 1 byte and 50 MB." }, 413);
      }

      const bytes = new Uint8Array(await fileBlob.arrayBuffer());
      const sigCheck = validateUploadedMagicBytes(order.mime_type, bytes, MAX_BYTES);
      if (!sigCheck.ok) {
        await admin.storage.from(BUCKET).remove([order.storage_path]).catch(() => {});
        await admin.from("ps_orders").update({ status: "FAILED", file_deleted_at: new Date().toISOString(), last_error: sigCheck.reason || "Invalid file content." }).eq("id", order.id);
        await admin.rpc("ps_refund_monthly_job_quota", { p_tenant_id: order.tenant_id });
        return json({ error: sigCheck.reason || "Uploaded file content does not match its declared type." }, 400);
      }

      let pageCount = 1;
      try {
        const counted = await countPdfOrImagePages(order.mime_type, bytes);
        if (counted !== null) pageCount = counted;
      } catch (e) {
        return json({ error: (e as Error).message || "Could not verify PDF integrity." }, 400);
      }

      const { data: svcs } = order.service_keys?.length
        ? await admin.from("ps_extra_services").select("service_key,label,price_paise,price_unit").eq("branch_id", order.branch_id).eq("enabled", true).in("service_key", order.service_keys)
        : { data: [] };

      const snapshot = calculateTrustedPrice({
        paperSize: order.paper_size, isColor: order.is_color, isDuplex: order.is_duplex,
        copies: order.copies, pageCount, pricingConfig: branch?.pricing_config || {},
        extraServices: (svcs || []) as never,
      });

      const nextStatus = branch?.auto_print ? "QUEUED" : "AWAITING_PAYMENT";
      const { error: updErr } = await admin.from("ps_orders").update({
        page_count: pageCount, byte_size: bytes.byteLength, subtotal_paise: snapshot.subtotal_paise,
        tax_paise: snapshot.tax_paise, total_paise: snapshot.total_paise,
        pricing_snapshot: snapshot, status: nextStatus, updated_at: new Date().toISOString(),
      }).eq("id", order.id);
      if (updErr) return json({ error: updErr.message }, 500);
      await admin.from("ps_order_events").insert({
        tenant_id: order.tenant_id, order_id: order.id, event_type: "UPLOAD_FINALIZED",
        from_status: "UPLOADED", to_status: nextStatus, detail: { page_count: pageCount, total_paise: snapshot.total_paise },
      });

      const { data: tenantUpi } = await admin.from("ps_tenants").select("name,upi_id,upi_payee_name").eq("id", order.tenant_id).maybeSingle();

      await notifyOrderUpdate({
        tenantId: order.tenant_id,
        branchId: order.branch_id,
        orderId: order.id,
        trackingHash: hash,
        ev: "UPLOAD_FINALIZED",
        status: nextStatus,
        paymentStatus: order.payment_status,
      });

      return json({
        success: true,
        status: nextStatus,
        token_number: order.token_number,
        pricing: snapshot,
        upi_id: tenantUpi?.upi_id || null,
        upi_payee_name: tenantUpi?.upi_payee_name || tenantUpi?.name || null,
      });
    }

    if (action === "track-status") {
      const hash = await sha256Hex(String(input.tracking_token || ""));
      const { data: order } = await admin.from("ps_orders")
        .select("id,token_number,status,payment_status,total_paise,page_count,copies,paper_size,is_color,is_duplex,rating,created_at,branch_id,tenant_id,tracking_expires_at,file_expires_at,file_deleted_at,customer_upi_ref,customer_paid_claimed_at")
        .eq("tracking_token_hash", hash).maybeSingle();
      if (!order) return json({ error: "Order not found." }, 404);
      if (isTrackingExpired(order)) return json({ error: "Tracking link has expired." }, 410);
      const { data: branch } = await admin.from("ps_branches").select("name").eq("id", order.branch_id).single();
      const { data: tenantUpi } = await admin.from("ps_tenants").select("name,upi_id,upi_payee_name").eq("id", order.tenant_id).maybeSingle();
      const { data: events } = await admin.from("ps_order_events").select("event_type,to_status,created_at").eq("order_id", order.id).order("created_at");
      return json({
        order: {
          ...order,
          counter_name: branch?.name || "Counter",
          upi_id: tenantUpi?.upi_id || null,
          upi_payee_name: tenantUpi?.upi_payee_name || tenantUpi?.name || null,
          realtime_topic: `ps_track_${hash.slice(0, 32)}`,
        },
        events: events || [],
      });
    }

    if (action === "order-claim-upi-payment") {
      const ipRl = await checkRateLimit(`upi_claim:ip:${clientIp}`, 15, 600);
      if (!ipRl.allowed) return json({ error: "Too many payment confirmations. Please wait a moment and try again." }, 429);
      const trackingToken = String(input.tracking_token || "").trim();
      if (!trackingToken) return json({ error: "Tracking token is required." }, 400);
      const hash = await sha256Hex(trackingToken);
      const { data: order } = await admin.from("ps_orders")
        .select("id,tenant_id,branch_id,status,payment_status,total_paise,tracking_expires_at")
        .eq("tracking_token_hash", hash).maybeSingle();
      if (!order) return json({ error: "Order not found." }, 404);
      if (isTrackingExpired(order)) return json({ error: "Tracking link has expired." }, 410);
      if (order.payment_status === "PAID") return json({ error: "This order is already marked PAID." }, 409);
      if (["CANCELLED", "FAILED"].includes(String(order.status))) {
        return json({ error: `Cannot submit payment for ${order.status} order.` }, 409);
      }
      const utr = String(input.utr || "").trim().slice(0, 32);
      if (utr && !/^[A-Za-z0-9._-]{6,32}$/.test(utr)) {
        return json({ error: "UTR / Reference number must be 6–32 letters or digits (no spaces)." }, 400);
      }
      const claimedAt = new Date().toISOString();
      const { error: uErr } = await admin.from("ps_orders").update({
        customer_upi_ref: utr || null,
        customer_paid_claimed_at: claimedAt,
        updated_at: claimedAt,
      }).eq("id", order.id);
      if (uErr) return json({ error: "Could not save payment confirmation." }, 500);
      await admin.from("ps_order_events").insert({
        tenant_id: order.tenant_id,
        order_id: order.id,
        event_type: "CUSTOMER_UPI_CLAIMED",
        from_status: order.status,
        to_status: order.status,
        detail: { utr: utr || null },
      });
      await notifyOrderUpdate({
        tenantId: order.tenant_id,
        branchId: order.branch_id,
        orderId: order.id,
        trackingHash: hash,
        ev: "CUSTOMER_UPI_CLAIMED",
        status: order.status,
        paymentStatus: order.payment_status,
      });
      return json({
        ok: true,
        customer_upi_ref: utr || null,
        customer_paid_claimed_at: claimedAt,
      });
    }

    if (action === "submit-rating") {
      const hash = await sha256Hex(String(input.tracking_token || ""));
      const rating = Math.floor(Number(input.rating));
      if (rating < 1 || rating > 5) return json({ error: "Rating must be 1–5." }, 400);
      const { data: order } = await admin.from("ps_orders").select("id,status,tracking_expires_at").eq("tracking_token_hash", hash).maybeSingle();
      if (!order) return json({ error: "Order not found." }, 404);
      if (isTrackingExpired(order)) return json({ error: "Tracking link has expired." }, 410);
      await admin.from("ps_orders").update({ rating, rating_comment: input.comment ? String(input.comment).slice(0, 300) : null }).eq("id", order.id);
      return json({ ok: true });
    }

    // ─────────────────────────────────────────────────────────────────────────
    // 2. WINDOWS PRINT AGENT (outbound HTTPS poll with scoped x-agent-key!)
    // ─────────────────────────────────────────────────────────────────────────
    if (action === "agent-poll") {
      const ag = await requireAgentKey();
      if ("error" in ag) return ag.error;
      const { keyRow } = ag;

      const { data: tenant } = await admin.from("ps_tenants").select("id,name,status,trial_ends_at,subscription_ends_at,ps_plans(name,max_printers)").eq("id", keyRow.tenant_id).single();
      const { data: branch } = await admin.from("ps_branches").select("*").eq("id", keyRow.branch_id).eq("tenant_id", keyRow.tenant_id).single();
      if (!tenant || !branch) return json({ error: "Branch not found." }, 404);
      const agPlanObj = (tenant as Record<string, unknown>).ps_plans as { name?: string; max_printers?: number } | null;
      const agMaxPrinters = Math.max(1, Number(agPlanObj?.max_printers || 2));

      // Opportunistically purge up to 5 expired/abandoned files for this branch
      await purgeExpiredFiles({ branchId: branch.id, limit: 5 }).catch(() => {});

      const rawInstalled = Array.isArray(input.printers) ? input.printers.map(String) : [];
      const rawStatusRows = Array.isArray(input.printer_status) ? input.printer_status : [];
      const installed = rawInstalled.filter((n) => n && !isVirtualPrinter(n));
      const statusRows = rawStatusRows.filter((r) => {
        const nm = String(r?.printer_name || r?.name || "").trim();
        return nm && !isVirtualPrinter(nm);
      });
      const virtualSeen = [
        ...rawInstalled.filter((n) => isVirtualPrinter(n)),
        ...rawStatusRows.map((r) => String(r?.printer_name || r?.name || "").trim()).filter((n) => isVirtualPrinter(n)),
      ];
      if (virtualSeen.length) {
        const uniqVirt = [...new Set(virtualSeen)];
        await admin.from("ps_printers").delete().eq("branch_id", branch.id).in("printer_name", uniqVirt);
      }

      const { error: agUpdErr } = await admin.from("ps_agent_keys").update({
        last_seen_at: new Date().toISOString(),
        last_version: input.agent_version ? String(input.agent_version).slice(0, 30) : null,
        last_printers: installed,
      }).eq("id", keyRow.id);
      if (agUpdErr) console.error("agent-poll key update error:", agUpdErr.message);

      for (const r of statusRows) {
        const pName = String(r.printer_name || r.name || "").trim().slice(0, 120);
        if (!pName || isVirtualPrinter(pName)) continue;
        const st = ["READY", "PRINTING", "WARNING", "PAUSED", "OFFLINE", "ERROR", "UNKNOWN"].includes(String(r.state)) ? String(r.state) : "UNKNOWN";
        const { error: prUpdErr } = await admin.from("ps_printers").upsert({
          branch_id: branch.id, tenant_id: tenant.id, printer_name: pName,
          state: st, queue_length: Math.max(0, Number(r.queue_length) || 0),
          paper_level_percent: typeof r.paper_level_percent === "number" ? r.paper_level_percent : null,
          toner_level_percent: typeof r.toner_level_percent === "number" ? r.toner_level_percent : null,
          ink_level_percent: typeof r.ink_level_percent === "number" ? r.ink_level_percent : null,
          alerts: Array.isArray(r.alerts) ? r.alerts.map(String) : [],
          status_detail: r.status_detail ? String(r.status_detail).slice(0, 200) : null,
          checked_at: new Date().toISOString(),
        }, { onConflict: "branch_id,printer_name" });
        if (prUpdErr) console.error("agent-poll printer upsert error:", prUpdErr.message);
      }

      const sub = isSubscriptionActive(tenant);
      if (!sub.ok || branch.queue_paused) return json({ job: null, shop: { name: tenant.name, short_code: branch.short_code }, paused: branch.queue_paused, subscription_ok: sub.ok });

      const { data: candidates } = await admin.from("ps_orders")
        .select("*").eq("branch_id", branch.id).eq("status", "QUEUED").eq("reconcile_required", false)
        .order("created_at", { ascending: true }).limit(10);
      if (!candidates?.length) return json({ job: null, shop: { name: tenant.name, short_code: branch.short_code }, subscription_ok: true });

      // Enforce active plan max_printers on auto-routing fallback too so unconfigured shops
      // cannot bypass plan limits simply by leaving Color/B&W pools blank.
      // Interleave B&W and Color pools round-robin so over-limit shops keep both modes active when capped.
      const bwCfg = Array.isArray(branch.bw_printers) ? branch.bw_printers.filter((n: string) => n && installed.includes(n)) : [];
      const clrCfg = Array.isArray(branch.color_printers) ? branch.color_printers.filter((n: string) => n && installed.includes(n)) : [];
      const configuredUnion = new Set<string>();
      for (let i = 0; i < Math.max(bwCfg.length, clrCfg.length); i++) {
        if (bwCfg[i]) configuredUnion.add(bwCfg[i]);
        if (clrCfg[i]) configuredUnion.add(clrCfg[i]);
      }
      const eligibleInstalled = installed.length <= agMaxPrinters
        ? installed
        : [
            ...[...configuredUnion].slice(0, agMaxPrinters),
            ...installed.filter((n) => !configuredUnion.has(n)).sort().slice(0, Math.max(0, agMaxPrinters - configuredUnion.size)),
          ].slice(0, agMaxPrinters);

      let chosenOrder = null;
      let printer: string | null = null;
      let waitingReason = "No healthy compatible printer available.";
      for (const cand of candidates) {
        const pool = cand.is_color ? (branch.color_printers || []) : (branch.bw_printers || []);
        const picked = choosePrinterForJob({
          pool, installed: eligibleInstalled, autoBalance: branch.auto_balance,
          healthRows: statusRows, healthAvailable: statusRows.length > 0,
          requestedPrinter: cand.requested_printer,
        });
        if (picked) {
          chosenOrder = cand;
          printer = picked;
          break;
        }
        waitingReason = cand.is_color
          ? ((branch.color_printers || []).length ? "Configured Color printer is offline or unavailable." : "No healthy Color printer available.")
          : ((branch.bw_printers || []).length ? "Configured B&W printer is offline or unavailable." : "No healthy B&W printer available.");
      }
      if (!chosenOrder || !printer) return json({ job: null, waiting_reason: waitingReason });

      const { data: claimed } = await admin.rpc("ps_claim_next_print_job", { p_branch_id: branch.id, p_order_id: chosenOrder.id, p_printer_name: printer });
      if (!claimed) return json({ job: null });

      await notifyOrderUpdate({
        tenantId: tenant.id,
        branchId: branch.id,
        orderId: claimed.id,
        trackingHash: chosenOrder.tracking_token_hash,
        ev: "JOB_PROCESSING",
        status: "PROCESSING",
        paymentStatus: chosenOrder.payment_status,
      });

      const { data: signed } = await admin.storage.from(BUCKET).createSignedUrl(claimed.storage_path, 300);
      return json({
        shop: { name: tenant.name, short_code: branch.short_code },
        job: {
          id: claimed.id, token_number: claimed.token_number, file_name: claimed.file_name,
          mime_type: claimed.mime_type, printer, copies: claimed.copies,
          paper_size: claimed.paper_size, is_color: claimed.is_color, is_duplex: claimed.is_duplex,
          orientation: claimed.orientation, page_range: claimed.page_range,
          page_scaling: claimed.page_scaling, custom_scale_percent: claimed.custom_scale_percent,
          download_url: signed?.signedUrl || null,
        },
      });
    }

    if (action === "agent-report") {
      const ag = await requireAgentKey();
      if ("error" in ag) return ag.error;
      const orderId = String(input.job_id || "");
      const ok = Boolean(input.ok);
      const { data: order } = await admin.from("ps_orders").select("*").eq("id", orderId).eq("branch_id", ag.keyRow.branch_id).maybeSingle();
      if (!order) return json({ error: "Job not found for this counter." }, 404);

      const nextStatus = ok ? "COMPLETED" : input.reconcile_required ? "PROCESSING" : "FAILED";
      await admin.from("ps_orders").update({
        status: nextStatus,
        reconcile_required: Boolean(input.reconcile_required),
        last_error: ok ? null : String(input.error || "Print failed").slice(0, 300),
        completed_at: ok ? new Date().toISOString() : null,
        updated_at: new Date().toISOString(),
      }).eq("id", order.id);
      await admin.from("ps_order_events").insert({
        tenant_id: order.tenant_id, order_id: order.id,
        event_type: ok ? "PRINT_COMPLETED" : "PRINT_FAILED",
        from_status: order.status, to_status: nextStatus,
        detail: ok ? { printer: order.assigned_printer } : { error: input.error || "Print failed" },
      });

      // Immediate privacy delete if customer selected "Immediately after print"
      if (ok && order.storage_path && order.file_expires_at === null) {
        await admin.storage.from(BUCKET).remove([order.storage_path]).catch(() => {});
        await admin.from("ps_orders").update({ file_deleted_at: new Date().toISOString() }).eq("id", order.id);
      }
      await notifyOrderUpdate({
        tenantId: order.tenant_id,
        branchId: order.branch_id,
        orderId: order.id,
        trackingHash: order.tracking_token_hash,
        ev: ok ? "PRINT_COMPLETED" : "PRINT_FAILED",
        status: nextStatus,
        paymentStatus: order.payment_status,
      });
      return json({ ok: true, status: nextStatus });
    }

    // ─────────────────────────────────────────────────────────────────────────
    // 3. SHOP OWNER / TENANT SELF-SERVE ONBOARDING & PORTAL (JWT Auth)
    // ─────────────────────────────────────────────────────────────────────────
    if (action === "tenant-signup") {
      const user = await getAuthUser();
      if (!user) return json({ error: "Sign in first to register your print shop." }, 401);
      const rl = await checkRateLimit(`signup:user:${user.id}`, 3, 3600);
      if (!rl.allowed) return json({ error: "Too many shop creation attempts. Please try again later." }, 429);
      const { data: pa } = await admin.from("ps_platform_admins").select("role_code").eq("user_id", user.id).eq("is_active", true).maybeSingle();
      if (!pa) {
        const { count } = await admin.from("ps_tenants").select("id", { count: "exact", head: true }).eq("owner_user_id", user.id);
        if ((count || 0) >= 3) {
          return json({ error: "Maximum of 3 shops allowed per account. Contact Super Admin for more branches." }, 403);
        }
      }
      const name = String(input.shop_name || "").trim();
      if (name.length < 2) return json({ error: "Shop name is required." }, 400);
      const slug = (name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "shop") + "-" + Math.random().toString(36).slice(2, 6);
      const code = shortCode(name);

      const { data: tenant, error: tErr } = await admin.from("ps_tenants").insert({
        slug, name, owner_user_id: user.id, plan_id: "trial", status: "TRIAL",
        trial_ends_at: new Date(Date.now() + 14 * 86400000).toISOString(),
        contact_email: user.email, contact_phone: input.contact_phone || null, address: input.address || null,
      }).select("*").single();
      if (tErr || !tenant) return json({ error: tErr?.message || "Could not create shop." }, 500);

      const { data: branch } = await admin.from("ps_branches").insert({
        tenant_id: tenant.id, name: "Main Counter", short_code: code,
        pricing_config: { rates_paise: DEFAULT_RATES_PAISE, tax_rate_bps: 0, minimum_order_paise: 0 },
      }).select("*").single();

      await admin.from("ps_tenant_users").insert({
        tenant_id: tenant.id, user_id: user.id, role_code: "BUSINESS_OWNER", full_name: input.owner_name || user.email,
      });
      await admin.from("ps_extra_services").insert([
        { tenant_id: tenant.id, branch_id: branch.id, service_key: "LAMINATION", label: "Lamination", price_paise: 2000, price_unit: "PAGE", sort_order: 1 },
        { tenant_id: tenant.id, branch_id: branch.id, service_key: "SPIRAL_BINDING", label: "Spiral Binding", price_paise: 4000, price_unit: "COPY", sort_order: 2 },
        { tenant_id: tenant.id, branch_id: branch.id, service_key: "STAPLING", label: "Stapling", price_paise: 500, price_unit: "COPY", sort_order: 3 },
      ]);
      await audit(tenant.id, user.id, "TENANT_CREATED", "tenant", tenant.id, { name, short_code: code, plan: "trial" });
      return json({ tenant, branch }, 201);
    }

    if (action === "my-session") {
      const user = await getAuthUser();
      if (!user) return json({ error: "Authentication required." }, 401);
      const { data: pa } = await admin.from("ps_platform_admins").select("role_code,full_name").eq("user_id", user.id).eq("is_active", true).maybeSingle();
      const { data: memberships } = await admin.from("ps_tenant_users").select("*, ps_tenants(*, ps_plans(*))").eq("user_id", user.id).eq("is_active", true);
      const enrichedMemberships = (memberships || []).map((m) => {
        const t = (m as Record<string, unknown>).ps_tenants as Record<string, unknown> | null;
        if (!t) return m;
        const p = t.ps_plans as { features?: unknown } | null;
        return {
          ...m,
          ps_tenants: {
            ...t,
            effective_features: resolveEffectiveFeatures(p?.features, t.feature_overrides),
          },
        };
      });
      const tenantIds = enrichedMemberships.map((m) => m.tenant_id);
      const { data: rawBranches } = tenantIds.length ? await admin.from("ps_branches").select("*").in("tenant_id", tenantIds).order("created_at", { ascending: true }) : { data: [] };
      const branches = (rawBranches || []).filter((b) => {
        const mem = enrichedMemberships.find((m) => m.tenant_id === b.tenant_id);
        if (!mem) return false;
        if (["BUSINESS_OWNER", "BUSINESS_MANAGER"].includes(String(mem.role_code)) || !mem.branch_id) return true;
        return mem.branch_id === b.id;
      });
      const { data: agents } = tenantIds.length
        ? await admin.from("ps_agent_keys").select("tenant_id,branch_id,label,key_prefix,last_seen_at,last_version,last_printers").in("tenant_id", tenantIds).is("revoked_at", null)
        : { data: [] };
      return json({ user: { id: user.id, email: user.email }, platform_admin: pa || null, memberships: enrichedMemberships, branches, agents: agents || [] });
    }

    if (action === "branches-list") {
      const auth = await requireTenantMember(input.tenant_id ? String(input.tenant_id) : undefined);
      if ("error" in auth) return auth.error;
      const tid = auth.membership.tenant_id;
      const { data: tenant } = await admin.from("ps_tenants").select("id,plan_id,ps_plans(max_branches,max_staff,max_printers)").eq("id", tid).single();
      const planObj = (tenant as Record<string, unknown> | null)?.ps_plans as { max_branches?: number; max_staff?: number; max_printers?: number } | null;
      let q = admin.from("ps_branches").select("*").eq("tenant_id", tid).order("created_at", { ascending: true });
      if (!["BUSINESS_OWNER", "BUSINESS_MANAGER"].includes(auth.membership.role_code) && auth.membership.branch_id) {
        q = q.eq("id", auth.membership.branch_id);
      }
      const { data: branches, error } = await q;
      if (error) return json({ error: error.message }, 500);
      const { count: totalBranches } = await admin.from("ps_branches").select("id", { count: "exact", head: true }).eq("tenant_id", tid);
      return json({
        branches: branches || [],
        used_branches: totalBranches ?? (branches || []).length,
        max_branches: Math.max(1, Number(planObj?.max_branches || 1)),
      });
    }

    if (action === "branch-create") {
      const auth = await requireTenantMember(input.tenant_id ? String(input.tenant_id) : undefined, ["BUSINESS_OWNER", "BUSINESS_MANAGER"]);
      if ("error" in auth) return auth.error;
      const tid = auth.membership.tenant_id;
      const name = String(input.name || "").trim().slice(0, 60);
      if (name.length < 2) return json({ error: "Counter / branch name must be at least 2 characters." }, 400);

      const { data: tenant } = await admin.from("ps_tenants").select("id,name,plan_id,ps_plans(max_branches)").eq("id", tid).single();
      const planObj = (tenant as Record<string, unknown> | null)?.ps_plans as { max_branches?: number } | null;
      const maxBranches = Math.max(1, Number(planObj?.max_branches || 1));
      const { count: curCount } = await admin.from("ps_branches").select("id", { count: "exact", head: true }).eq("tenant_id", tid);
      if ((curCount || 0) >= maxBranches) {
        return json({
          error: `Counter limit reached (${curCount}/${maxBranches}). Upgrade your plan to add more counters or branches.`,
          code: "BRANCH_LIMIT_REACHED",
          used_branches: curCount || 0,
          max_branches: maxBranches,
        }, 402);
      }

      const { data: firstBranch } = await admin.from("ps_branches").select("pricing_config,default_expire_minutes").eq("tenant_id", tid).order("created_at", { ascending: true }).limit(1).maybeSingle();
      let newBranch: Record<string, unknown> | null = null;
      let lastErr = "";
      for (let attempt = 0; attempt < 5; attempt++) {
        const code = shortCode(name + (attempt ? String(attempt) : ""));
        const { data: ins, error: iErr } = await admin.from("ps_branches").insert({
          tenant_id: tid,
          name,
          short_code: code,
          address: input.address ? String(input.address).trim().slice(0, 200) : null,
          contact_phone: input.contact_phone ? String(input.contact_phone).trim().slice(0, 20) : null,
          is_open: true,
          auto_print: false,
          auto_balance: true,
          default_expire_minutes: Number(firstBranch?.default_expire_minutes ?? 1440),
          pricing_config: firstBranch?.pricing_config || { rates_paise: DEFAULT_RATES_PAISE, tax_rate_bps: 0, minimum_order_paise: 0 },
        }).select("*").single();
        if (!iErr && ins) { newBranch = ins; break; }
        lastErr = iErr?.message || "Could not create counter.";
        if (iErr?.code !== "23505") break;
      }
      if (!newBranch) return json({ error: lastErr || "Could not generate unique QR code." }, 500);

      await admin.from("ps_extra_services").insert([
        { tenant_id: tid, branch_id: newBranch.id, service_key: "LAMINATION", label: "Lamination", price_paise: 2000, price_unit: "PAGE", sort_order: 1 },
        { tenant_id: tid, branch_id: newBranch.id, service_key: "SPIRAL_BINDING", label: "Spiral Binding", price_paise: 4000, price_unit: "COPY", sort_order: 2 },
        { tenant_id: tid, branch_id: newBranch.id, service_key: "STAPLING", label: "Stapling", price_paise: 500, price_unit: "COPY", sort_order: 3 },
      ]);
      await audit(tid, auth.user.id, "BRANCH_CREATED", "branch", String(newBranch.id), { name, short_code: newBranch.short_code });
      return json({
        ok: true,
        branch: newBranch,
        used_branches: (curCount || 0) + 1,
        max_branches: maxBranches,
      }, 201);
    }

    if (action === "staff-list") {
      const auth = await requireTenantMember(input.tenant_id ? String(input.tenant_id) : undefined, ["BUSINESS_OWNER", "BUSINESS_MANAGER"]);
      if ("error" in auth) return auth.error;
      const tid = auth.membership.tenant_id;
      const { data: tenant } = await admin.from("ps_tenants").select("id,ps_plans(max_staff)").eq("id", tid).single();
      const planObj = (tenant as Record<string, unknown> | null)?.ps_plans as { max_staff?: number } | null;
      const maxStaff = Math.max(1, Number(planObj?.max_staff || 2));
      const { data: rows, error } = await admin.from("ps_tenant_users").select("id,tenant_id,user_id,branch_id,role_code,full_name,is_active,created_at").eq("tenant_id", tid).order("created_at", { ascending: true });
      if (error) return json({ error: error.message }, 500);
      const { data: branches } = await admin.from("ps_branches").select("id,name").eq("tenant_id", tid);
      const bMap = new Map((branches || []).map((b) => [b.id, b.name]));
      const enriched = await Promise.all((rows || []).map(async (r) => {
        let email = "";
        try {
          const u = await admin.auth.admin.getUserById(r.user_id);
          email = u?.data?.user?.email || "";
        } catch {}
        return {
          ...r,
          email,
          branch_name: r.branch_id ? (bMap.get(r.branch_id) || "Counter") : "All Counters",
        };
      }));
      const activeIds = new Set((rows || []).filter((r) => r.is_active).map((r) => r.user_id));
      return json({
        staff: enriched,
        used_staff: activeIds.size,
        max_staff: maxStaff,
      });
    }

    if (action === "staff-create") {
      const auth = await requireTenantMember(input.tenant_id ? String(input.tenant_id) : undefined, ["BUSINESS_OWNER", "BUSINESS_MANAGER"]);
      if ("error" in auth) return auth.error;
      const tid = auth.membership.tenant_id;
      const roleCode = String(input.role_code || "COUNTER_OPERATOR").toUpperCase();
      const assignableRoles = auth.membership.role_code === "BUSINESS_OWNER"
        ? ["BUSINESS_MANAGER", "BRANCH_MANAGER", "COUNTER_OPERATOR", "PRINT_TECHNICIAN", "ACCOUNTANT"]
        : ["BRANCH_MANAGER", "COUNTER_OPERATOR", "PRINT_TECHNICIAN", "ACCOUNTANT"];
      if (!assignableRoles.includes(roleCode)) {
        return json({ error: "Selected role is not allowed for your account." }, 403);
      }

      const fullName = String(input.full_name || "").trim().slice(0, 80);
      const email = String(input.email || "").trim().toLowerCase();
      const password = String(input.password || "");
      if (fullName.length < 2) return json({ error: "Staff full name is required (min 2 characters)." }, 400);
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json({ error: "Please enter a valid staff email address." }, 400);
      if (password.length < 8) return json({ error: "Temporary password must be at least 8 characters." }, 400);

      let branchId: string | null = input.branch_id ? String(input.branch_id).trim() : null;
      if (branchId) {
        const { data: ownedBr } = await admin.from("ps_branches").select("id").eq("id", branchId).eq("tenant_id", tid).maybeSingle();
        if (!ownedBr) return json({ error: "Assigned counter does not belong to this shop." }, 404);
        branchId = ownedBr.id;
      }

      const { data: tenant } = await admin.from("ps_tenants").select("id,ps_plans(max_staff)").eq("id", tid).single();
      const planObj = (tenant as Record<string, unknown> | null)?.ps_plans as { max_staff?: number } | null;
      const maxStaff = Math.max(1, Number(planObj?.max_staff || 2));
      const { data: curRows } = await admin.from("ps_tenant_users").select("user_id").eq("tenant_id", tid).eq("is_active", true);
      const usedStaff = new Set((curRows || []).map((r) => r.user_id)).size;
      if (usedStaff >= maxStaff) {
        return json({
          error: `Staff limit reached (${usedStaff}/${maxStaff}). Upgrade your plan to add more staff accounts.`,
          code: "STAFF_LIMIT_REACHED",
          used_staff: usedStaff,
          max_staff: maxStaff,
        }, 402);
      }

      const { data: created, error: cErr } = await admin.auth.admin.createUser({
        email,
        password,
        email_confirm: true,
        user_metadata: { full_name: fullName },
      });
      if (cErr || !created?.user) {
        const msg = String(cErr?.message || "Could not create staff login.");
        if (/already|exists|registered/i.test(msg)) {
          return json({ error: "This email already has an account. Please use a separate email address for this staff member." }, 409);
        }
        return json({ error: msg }, 400);
      }

      const { data: member, error: mErr } = await admin.from("ps_tenant_users").insert({
        tenant_id: tid,
        user_id: created.user.id,
        branch_id: branchId,
        role_code: roleCode,
        full_name: fullName,
        is_active: true,
        granted_by: auth.user.id,
      }).select("*").single();
      if (mErr || !member) {
        await admin.auth.admin.deleteUser(created.user.id).catch(() => {});
        return json({ error: mErr?.message || "Could not assign staff member to shop." }, 500);
      }

      await audit(tid, auth.user.id, "STAFF_CREATED", "staff", member.id, { role_code: roleCode, branch_id: branchId, email });
      return json({
        ok: true,
        member: { ...member, email },
        used_staff: usedStaff + 1,
        max_staff: maxStaff,
      }, 201);
    }

    if (action === "staff-toggle-active") {
      const auth = await requireTenantMember(input.tenant_id ? String(input.tenant_id) : undefined, ["BUSINESS_OWNER", "BUSINESS_MANAGER"]);
      if ("error" in auth) return auth.error;
      const tid = auth.membership.tenant_id;
      const memberId = String(input.member_id || "");
      const nextActive = Boolean(input.is_active);
      const { data: target } = await admin.from("ps_tenant_users").select("*").eq("id", memberId).eq("tenant_id", tid).maybeSingle();
      if (!target) return json({ error: "Staff member not found." }, 404);
      if (target.role_code === "BUSINESS_OWNER") return json({ error: "Cannot deactivate the shop owner." }, 409);
      if (target.user_id === auth.user.id) return json({ error: "Cannot deactivate your own account." }, 409);
      if (auth.membership.role_code === "BUSINESS_MANAGER" && target.role_code === "BUSINESS_MANAGER") {
        return json({ error: "Only the Shop Owner can manage other Managers." }, 403);
      }
      if (nextActive && !target.is_active) {
        const { data: tenant } = await admin.from("ps_tenants").select("id,ps_plans(max_staff)").eq("id", tid).single();
        const planObj = (tenant as Record<string, unknown> | null)?.ps_plans as { max_staff?: number } | null;
        const maxStaff = Math.max(1, Number(planObj?.max_staff || 2));
        const { data: curRows } = await admin.from("ps_tenant_users").select("user_id").eq("tenant_id", tid).eq("is_active", true);
        const usedStaff = new Set((curRows || []).map((r) => r.user_id)).size;
        if (usedStaff >= maxStaff) {
          return json({ error: `Staff limit reached (${usedStaff}/${maxStaff}). Upgrade your plan or disable another staff member first.` }, 402);
        }
      }
      const { data: updated, error } = await admin.from("ps_tenant_users").update({ is_active: nextActive }).eq("id", target.id).eq("tenant_id", tid).select("*").single();
      if (error || !updated) return json({ error: error?.message || "Update failed." }, 500);
      await audit(tid, auth.user.id, "STAFF_STATUS_UPDATED", "staff", target.id, { is_active: nextActive });
      return json({ ok: true, member: updated });
    }

    if (action === "staff-update-role") {
      const auth = await requireTenantMember(input.tenant_id ? String(input.tenant_id) : undefined, ["BUSINESS_OWNER"]);
      if ("error" in auth) return auth.error;
      const tid = auth.membership.tenant_id;
      const memberId = String(input.member_id || "");
      const { data: target } = await admin.from("ps_tenant_users").select("*").eq("id", memberId).eq("tenant_id", tid).maybeSingle();
      if (!target) return json({ error: "Staff member not found." }, 404);
      if (target.role_code === "BUSINESS_OWNER") return json({ error: "Cannot change Shop Owner role." }, 409);
      const patch: Record<string, unknown> = {};
      if (input.role_code !== undefined) {
        const nextRole = String(input.role_code).toUpperCase();
        if (!["BUSINESS_MANAGER", "BRANCH_MANAGER", "COUNTER_OPERATOR", "PRINT_TECHNICIAN", "ACCOUNTANT"].includes(nextRole)) {
          return json({ error: "Invalid role." }, 400);
        }
        patch.role_code = nextRole;
      }
      if (input.branch_id !== undefined) {
        if (!input.branch_id) patch.branch_id = null;
        else {
          const { data: ownedBr } = await admin.from("ps_branches").select("id").eq("id", String(input.branch_id)).eq("tenant_id", tid).maybeSingle();
          if (!ownedBr) return json({ error: "Assigned counter does not belong to this shop." }, 404);
          patch.branch_id = ownedBr.id;
        }
      }
      if (!Object.keys(patch).length) return json({ error: "No changes provided." }, 400);
      const { data: updated, error } = await admin.from("ps_tenant_users").update(patch).eq("id", target.id).eq("tenant_id", tid).select("*").single();
      if (error || !updated) return json({ error: error?.message || "Update failed." }, 400);
      await audit(tid, auth.user.id, "STAFF_ROLE_UPDATED", "staff", target.id, patch);
      return json({ ok: true, member: updated });
    }

    if (action === "branch-update-settings") {
      const auth = await requireTenantMember(input.tenant_id ? String(input.tenant_id) : undefined, ["BUSINESS_OWNER", "BUSINESS_MANAGER", "BRANCH_MANAGER"]);
      if ("error" in auth) return auth.error;
      const branchId = String(input.branch_id || "");
      if (auth.membership.role_code === "BRANCH_MANAGER" && auth.membership.branch_id && auth.membership.branch_id !== branchId) {
        return json({ error: "You can only update your assigned counter." }, 403);
      }
      const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
      if (typeof input.name === "string" && input.name.trim().length >= 2) patch.name = input.name.trim().slice(0, 60);
      if (typeof input.is_open === "boolean") patch.is_open = input.is_open;
      if (typeof input.auto_print === "boolean") patch.auto_print = input.auto_print;
      if (typeof input.auto_balance === "boolean") patch.auto_balance = input.auto_balance;
      if (typeof input.queue_paused === "boolean") patch.queue_paused = input.queue_paused;
      if (input.default_expire_minutes !== undefined) {
        const em = Number(input.default_expire_minutes);
        if (Number.isFinite(em)) patch.default_expire_minutes = Math.max(0, Math.min(43200, Math.floor(em)));
      }
      const cleanPrinterList = (val: unknown) => {
        if (!Array.isArray(val)) return [];
        return [...new Set(val.map((n) => String(n || "").trim().slice(0, 120)).filter((n) => n && !isVirtualPrinter(n)))].slice(0, 20);
      };
      if (input.bw_printers !== undefined) patch.bw_printers = cleanPrinterList(input.bw_printers);
      if (input.color_printers !== undefined) patch.color_printers = cleanPrinterList(input.color_printers);
      if (input.pricing_config && typeof input.pricing_config === "object") {
        const pc = input.pricing_config as Record<string, unknown>;
        const cleanRates: Record<string, Record<string, number>> = {};
        if (pc.rates_paise && typeof pc.rates_paise === "object") {
          for (const [paper, row] of Object.entries(pc.rates_paise as Record<string, Record<string, unknown>>)) {
            if (!["A4", "A3", "A5", "LEGAL", "LETTER", "4X6"].includes(paper.toUpperCase()) || !row || typeof row !== "object") continue;
            cleanRates[paper.toUpperCase()] = {
              bw_simplex: Math.max(0, Math.min(100000, Math.floor(Number(row.bw_simplex) || 0))),
              bw_duplex: Math.max(0, Math.min(100000, Math.floor(Number(row.bw_duplex) || 0))),
              color_simplex: Math.max(0, Math.min(100000, Math.floor(Number(row.color_simplex) || 0))),
              color_duplex: Math.max(0, Math.min(100000, Math.floor(Number(row.color_duplex) || 0))),
            };
          }
        }
        patch.pricing_config = {
          rates_paise: Object.keys(cleanRates).length ? cleanRates : DEFAULT_RATES_PAISE,
          tax_rate_bps: Math.max(0, Math.min(5000, Math.floor(Number(pc.tax_rate_bps) || 0))),
          minimum_order_paise: Math.max(0, Math.min(100000, Math.floor(Number(pc.minimum_order_paise) || 0))),
        };
      }
      let printerQuotaOut: { used: number; max: number; plan_name: string } | null = null;
      if (input.bw_printers !== undefined || input.color_printers !== undefined) {
        const [{ data: tPlanRow }, { data: allTenantBranches }] = await Promise.all([
          admin.from("ps_tenants").select("plan_id,ps_plans(name,max_printers)").eq("id", auth.membership.tenant_id).single(),
          admin.from("ps_branches").select("id,bw_printers,color_printers").eq("tenant_id", auth.membership.tenant_id),
        ]);
        const targetBranchRow = (allTenantBranches || []).find((b) => b.id === branchId);
        if (!targetBranchRow) return json({ error: "Branch not found." }, 404);
        const planMeta = (tPlanRow as Record<string, unknown> | null)?.ps_plans as { name?: string; max_printers?: number } | null;
        const maxPrinters = Math.max(1, Number(planMeta?.max_printers || 2));
        const planName = String(planMeta?.name || (tPlanRow as Record<string, unknown> | null)?.plan_id || "current");
        const countUsedAcrossTenant = (overrideId?: string, overrideBw?: string[], overrideClr?: string[]) => {
          const used = new Set<string>();
          for (const br of allTenantBranches || []) {
            const bwArr = br.id === overrideId && overrideBw !== undefined ? overrideBw : (Array.isArray(br.bw_printers) ? br.bw_printers : []);
            const clrArr = br.id === overrideId && overrideClr !== undefined ? overrideClr : (Array.isArray(br.color_printers) ? br.color_printers : []);
            for (const pName of [...bwArr, ...clrArr]) {
              const nm = String(pName || "").trim();
              if (nm && !isVirtualPrinter(nm)) used.add(`${br.id}\0${nm}`);
            }
          }
          return used.size;
        };
        const currentUsed = countUsedAcrossTenant();
        const nextBw = patch.bw_printers !== undefined ? (patch.bw_printers as string[]) : undefined;
        const nextClr = patch.color_printers !== undefined ? (patch.color_printers as string[]) : undefined;
        const nextUsed = countUsedAcrossTenant(branchId, nextBw, nextClr);
        if (nextUsed > maxPrinters && nextUsed > currentUsed) {
          return json({
            error: `Printer limit reached (${currentUsed}/${maxPrinters} allowed on ${planName} plan). Unselect a printer or upgrade your plan to configure more.`,
            code: "PRINTER_LIMIT_REACHED",
            used_printers: currentUsed,
            max_printers: maxPrinters,
            plan_name: planName,
          }, 402);
        }
        printerQuotaOut = { used: nextUsed, max: maxPrinters, plan_name: planName };
      }

      const { data: branch, error: bErr } = await admin.from("ps_branches").update(patch)
        .eq("id", branchId).eq("tenant_id", auth.membership.tenant_id).select("*").single();
      if (bErr || !branch) return json({ error: bErr?.message || "Branch not found." }, 404);

      if (input.bw_printers !== undefined || input.color_printers !== undefined) {
        const colorSet = new Set<string>(Array.isArray(branch.color_printers) ? branch.color_printers : []);
        const { data: brPrinters } = await admin.from("ps_printers").select("printer_name").eq("branch_id", branch.id);
        for (const pRow of brPrinters || []) {
          const isClr = colorSet.has(pRow.printer_name);
          await admin.from("ps_printers").update({ supports_color: isClr }).eq("branch_id", branch.id).eq("printer_name", pRow.printer_name);
        }
      }

      if (auth.membership.role_code === "BUSINESS_OWNER") {
        const tenantPatch: Record<string, unknown> = {};
        if (input.brand_color && /^#[0-9a-f]{6}$/i.test(String(input.brand_color))) tenantPatch.brand_color = String(input.brand_color);
        if (input.address !== undefined) tenantPatch.address = String(input.address).slice(0, 200);
        if (input.contact_phone !== undefined) tenantPatch.contact_phone = String(input.contact_phone).slice(0, 20);
        if (input.upi_id !== undefined) {
          const rawUpi = input.upi_id === null ? "" : String(input.upi_id).trim();
          if (!rawUpi) {
            tenantPatch.upi_id = null;
          } else if (/^[a-zA-Z0-9._-]{2,64}@[a-zA-Z0-9]{2,32}$/.test(rawUpi)) {
            tenantPatch.upi_id = rawUpi;
          } else {
            return json({ error: "Please enter a valid UPI ID (example: myshop@okaxis)." }, 400);
          }
        }
        if (input.upi_payee_name !== undefined) {
          const rawName = input.upi_payee_name === null ? "" : String(input.upi_payee_name).trim().slice(0, 60);
          tenantPatch.upi_payee_name = rawName || null;
        }
        if (input.tax_id !== undefined) {
          const rawTax = input.tax_id === null ? "" : String(input.tax_id).trim().toUpperCase().replace(/[^A-Z0-9-]/g, "").slice(0, 20);
          tenantPatch.tax_id = rawTax || null;
        }
        if (input.logo_url === null || input.logo_url === "") {
          tenantPatch.logo_path = null;
        } else if (typeof input.logo_url === "string") {
          const { data: tFeat } = await admin.from("ps_tenants").select("feature_overrides, ps_plans(features)").eq("id", auth.membership.tenant_id).single();
          const tPlan = (tFeat as Record<string, unknown> | null)?.ps_plans as { features?: unknown } | null;
          const eff = resolveEffectiveFeatures(tPlan?.features, (tFeat as Record<string, unknown> | null)?.feature_overrides);
          if (!eff.custom_branding) {
            return json({ error: "Custom Shop Logo is not included in your current plan. Upgrade to unlock branding." }, 403);
          }
          if (/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(input.logo_url) && input.logo_url.length <= 200000) {
            tenantPatch.logo_path = input.logo_url;
          } else {
            return json({ error: "Logo must be a PNG, JPG, or WEBP image under 150 KB." }, 400);
          }
        }
        if (Object.keys(tenantPatch).length) {
          tenantPatch.updated_at = new Date().toISOString();
          const { error: tUpdErr } = await admin.from("ps_tenants").update(tenantPatch).eq("id", auth.membership.tenant_id);
          if (tUpdErr) return json({ error: tUpdErr.message || "Could not update shop settings." }, 400);
        }
      }
      await audit(auth.membership.tenant_id, auth.user.id, "BRANCH_SETTINGS_UPDATED", "branch", branchId, patch);
      return json({ ok: true, branch, ...(printerQuotaOut ? { printer_quota: printerQuotaOut } : {}) });
    }

    if (action === "my-invoices") {
      const auth = await requireTenantMember(input.tenant_id ? String(input.tenant_id) : undefined, ["BUSINESS_OWNER", "ACCOUNTANT", "BUSINESS_MANAGER"]);
      if ("error" in auth) return auth.error;
      const { data: invoices, error } = await admin.from("ps_subscription_invoices").select("*")
        .eq("tenant_id", auth.membership.tenant_id).order("created_at", { ascending: false }).limit(50);
      if (error) return json({ error: error.message }, 500);
      return json({ invoices: invoices || [] });
    }

    if (action === "job-download-url") {
      const auth = await requireTenantMember(input.tenant_id ? String(input.tenant_id) : undefined, ["BUSINESS_OWNER", "BUSINESS_MANAGER", "COUNTER_OPERATOR", "PRINT_TECHNICIAN", "BRANCH_MANAGER"]);
      if ("error" in auth) return auth.error;
      const { data: order } = await admin.from("ps_orders").select("id,branch_id,file_name,storage_path,file_deleted_at")
        .eq("id", String(input.order_id || "")).eq("tenant_id", auth.membership.tenant_id).maybeSingle();
      if (!order || !order.storage_path || order.file_deleted_at) return json({ error: "File is no longer available (expired or deleted)." }, 404);
      if (!["BUSINESS_OWNER", "BUSINESS_MANAGER"].includes(String(auth.membership.role_code)) && auth.membership.branch_id && order.branch_id !== auth.membership.branch_id) {
        return json({ error: "You can only access files on your assigned counter." }, 403);
      }
      const { data: signed, error: sErr } = await admin.storage.from(BUCKET).createSignedUrl(order.storage_path, 120);
      if (sErr || !signed) return json({ error: "Could not create signed download URL." }, 500);
      return json({ signed_url: signed.signedUrl, file_name: order.file_name, expires_in: 120 });
    }

    if (action === "agent-key-create") {
      const auth = await requireTenantMember(String(input.tenant_id || ""), ["BUSINESS_OWNER", "BUSINESS_MANAGER"]);
      if ("error" in auth) return auth.error;
      const { data: tFeat } = await admin.from("ps_tenants").select("feature_overrides, ps_plans(features)").eq("id", auth.membership.tenant_id).single();
      const tPlan = (tFeat as Record<string, unknown> | null)?.ps_plans as { features?: unknown } | null;
      const eff = resolveEffectiveFeatures(tPlan?.features, (tFeat as Record<string, unknown> | null)?.feature_overrides);
      if (!eff.pc_agent) {
        return json({ error: "Windows PC Agent pairing is not included in your current plan. Upgrade to unlock." }, 403);
      }
      const branchId = String(input.branch_id || "").trim();
      if (!branchId) return json({ error: "Branch ID is required." }, 400);
      const { data: ownedBranch } = await admin
        .from("ps_branches")
        .select("id")
        .eq("id", branchId)
        .eq("tenant_id", auth.membership.tenant_id)
        .maybeSingle();
      if (!ownedBranch) return json({ error: "Branch not found for this shop." }, 404);

      const rawKey = randomToken("pst_");
      const keyHash = await sha256Hex(rawKey);
      await admin.from("ps_agent_keys").update({ revoked_at: new Date().toISOString() }).eq("branch_id", ownedBranch.id).eq("tenant_id", auth.membership.tenant_id).is("revoked_at", null);
      await admin.from("ps_agent_keys").insert({
        tenant_id: auth.membership.tenant_id, branch_id: ownedBranch.id,
        label: String(input.label || "Counter PC").slice(0, 60),
        key_prefix: rawKey.slice(0, 10), key_hash: keyHash, created_by: auth.user.id,
      });
      await audit(auth.membership.tenant_id, auth.user.id, "AGENT_KEY_ROTATED", "branch", ownedBranch.id, { key_prefix: rawKey.slice(0, 10) });
      return json({ agent_key: rawKey, note: "Copy this key now — it is stored hashed and will not be shown again." }, 201);
    }

    if (action === "queue-list") {
      const auth = await requireTenantMember(input.tenant_id ? String(input.tenant_id) : undefined);
      if ("error" in auth) return auth.error;
      const tid = auth.membership.tenant_id;
      const isGlobalRole = ["BUSINESS_OWNER", "BUSINESS_MANAGER", "ACCOUNTANT"].includes(String(auth.membership.role_code));
      const reqBranchId = input.branch_id ? String(input.branch_id).trim() : "";
      const scopedBranchId = (!isGlobalRole && auth.membership.branch_id)
        ? String(auth.membership.branch_id)
        : reqBranchId;

      let oq = admin.from("ps_orders").select("*").eq("tenant_id", tid);
      let pq = admin.from("ps_printers").select("*").eq("tenant_id", tid);
      let aq = admin.from("ps_agent_keys")
        .select("tenant_id,branch_id,label,key_prefix,last_seen_at,last_version,last_printers")
        .eq("tenant_id", tid)
        .is("revoked_at", null);
      if (scopedBranchId) {
        oq = oq.eq("branch_id", scopedBranchId);
        pq = pq.eq("branch_id", scopedBranchId);
        aq = aq.eq("branch_id", scopedBranchId);
      }
      const { data: orders } = await oq.order("created_at", { ascending: false }).limit(150);
      const { data: printers } = await pq;
      const { data: agents } = await aq;
      let branchRouting: Record<string, unknown> | null = null;
      if (scopedBranchId) {
        const { data: br } = await admin.from("ps_branches")
          .select("id,bw_printers,color_printers,auto_balance")
          .eq("id", scopedBranchId).eq("tenant_id", tid).maybeSingle();
        if (br) branchRouting = br;
      }
      const [{ data: qTenantPlan }, { data: qAllBranches }] = await Promise.all([
        admin.from("ps_tenants").select("plan_id,ps_plans(name,max_printers)").eq("id", tid).maybeSingle(),
        admin.from("ps_branches").select("id,bw_printers,color_printers").eq("tenant_id", tid),
      ]);
      const qPlanMeta = (qTenantPlan as Record<string, unknown> | null)?.ps_plans as { name?: string; max_printers?: number } | null;
      const qUsedSet = new Set<string>();
      for (const br of qAllBranches || []) {
        for (const pName of [...(Array.isArray(br.bw_printers) ? br.bw_printers : []), ...(Array.isArray(br.color_printers) ? br.color_printers : [])]) {
          const nm = String(pName || "").trim();
          if (nm && !isVirtualPrinter(nm)) qUsedSet.add(`${br.id}\0${nm}`);
        }
      }
      const printerQuota = {
        used: qUsedSet.size,
        max: Math.max(1, Number(qPlanMeta?.max_printers || 2)),
        plan_name: String(qPlanMeta?.name || (qTenantPlan as Record<string, unknown> | null)?.plan_id || "current"),
      };
      return json({
        orders: orders || [],
        printers: (printers || []).filter((p) => !isVirtualPrinter(p.printer_name)),
        branch_routing: branchRouting,
        printer_quota: printerQuota,
        agents: (agents || []).map((a) => ({
          ...a,
          last_printers: Array.isArray(a.last_printers) ? a.last_printers.filter((n) => !isVirtualPrinter(n)) : [],
        })),
      });
    }

    if (action === "shop-reports") {
      const auth = await requireTenantMember(input.tenant_id ? String(input.tenant_id) : undefined);
      if ("error" in auth) return auth.error;
      const tid = auth.membership.tenant_id;
      const isGlobalRole = ["BUSINESS_OWNER", "BUSINESS_MANAGER", "ACCOUNTANT"].includes(String(auth.membership.role_code));
      const reqBranchId = input.branch_id ? String(input.branch_id).trim() : "";

      const { data: branchRows } = await admin.from("ps_branches")
        .select("id,name,short_code,is_open")
        .eq("tenant_id", tid)
        .order("created_at", { ascending: true });
      const allBranches = branchRows || [];
      const branchById = new Map(allBranches.map((b) => [String(b.id), b]));

      let scopedBranchId = "";
      if (!isGlobalRole && auth.membership.branch_id) {
        scopedBranchId = String(auth.membership.branch_id);
      } else if (reqBranchId) {
        if (!branchById.has(reqBranchId)) return json({ error: "Counter not found in your shop." }, 404);
        scopedBranchId = reqBranchId;
      }

      const IST_OFFSET_MS = 330 * 60 * 1000;
      const toIstDate = (ts: string | number | Date) => {
        const d = new Date(new Date(ts).getTime() + IST_OFFSET_MS);
        return d.toISOString().slice(0, 10);
      };
      const todayIst = toIstDate(Date.now());
      const dateRe = /^\d{4}-\d{2}-\d{2}$/;
      const fromDate = typeof input.from_date === "string" && dateRe.test(input.from_date.trim())
        ? input.from_date.trim()
        : todayIst;
      const toDate = typeof input.to_date === "string" && dateRe.test(input.to_date.trim())
        ? input.to_date.trim()
        : todayIst;
      const startMs = Date.parse(`${fromDate}T00:00:00+05:30`);
      const endMs = Date.parse(`${toDate}T23:59:59.999+05:30`);
      if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return json({ error: "Invalid date range." }, 400);
      if (startMs > endMs) return json({ error: "From date cannot be after To date." }, 400);
      if ((endMs - startMs) > 366 * 86400_000) return json({ error: "Report range cannot exceed 366 days." }, 400);
      const startIso = new Date(startMs).toISOString();
      const endIso = new Date(endMs).toISOString();

      let oq = admin.from("ps_orders")
        .select("id,token_number,branch_id,source_type,customer_name,status,payment_status,file_name,page_count,copies,paper_size,is_color,is_duplex,subtotal_paise,discount_paise,tax_paise,total_paise,paid_paise,refunded_paise,assigned_printer,rating,created_at,completed_at")
        .eq("tenant_id", tid)
        .gte("created_at", startIso)
        .lte("created_at", endIso);
      let pq = admin.from("ps_order_payments")
        .select("order_id,branch_id,method,amount_paise,created_at")
        .eq("tenant_id", tid)
        .eq("status", "CONFIRMED")
        .gte("created_at", startIso)
        .lte("created_at", endIso);
      if (scopedBranchId) {
        oq = oq.eq("branch_id", scopedBranchId);
        pq = pq.eq("branch_id", scopedBranchId);
      }

      const [{ data: orderRows, error: oErr }, { data: payRows, error: pErr }] = await Promise.all([
        oq.order("created_at", { ascending: false }).limit(5000),
        pq.order("created_at", { ascending: false }).limit(5000),
      ]);
      if (oErr) return json({ error: oErr.message }, 500);
      if (pErr) return json({ error: pErr.message }, 500);

      const ordersList = orderRows || [];
      const paymentsList = payRows || [];
      const truncated = ordersList.length >= 5000 || paymentsList.length >= 5000;

      const paymentsByMethod: Record<string, { amount_paise: number; count: number }> = {
        UPI: { amount_paise: 0, count: 0 },
        CASH: { amount_paise: 0, count: 0 },
        ONLINE: { amount_paise: 0, count: 0 },
        LOYALTY: { amount_paise: 0, count: 0 },
      };
      const orderMethods = new Map<string, Set<string>>();
      const counterPayTotals = new Map<string, { upi_paise: number; cash_paise: number; online_paise: number; loyalty_paise: number }>();

      for (const p of paymentsList) {
        const m = String(p.method || "CASH").toUpperCase();
        const amt = Math.max(0, Math.round(Number(p.amount_paise || 0)));
        if (!paymentsByMethod[m]) paymentsByMethod[m] = { amount_paise: 0, count: 0 };
        paymentsByMethod[m].amount_paise += amt;
        paymentsByMethod[m].count += 1;
        const oid = String(p.order_id || "");
        if (oid) {
          let s = orderMethods.get(oid);
          if (!s) { s = new Set(); orderMethods.set(oid, s); }
          s.add(m);
        }
        const bid = String(p.branch_id || "");
        if (bid) {
          let ct = counterPayTotals.get(bid);
          if (!ct) { ct = { upi_paise: 0, cash_paise: 0, online_paise: 0, loyalty_paise: 0 }; counterPayTotals.set(bid, ct); }
          if (m === "UPI") ct.upi_paise += amt;
          else if (m === "CASH") ct.cash_paise += amt;
          else if (m === "ONLINE") ct.online_paise += amt;
          else if (m === "LOYALTY") ct.loyalty_paise += amt;
        }
      }

      const summary = {
        orders_total: 0,
        orders_completed: 0,
        orders_active: 0,
        orders_cancelled: 0,
        orders_failed: 0,
        revenue_billed_paise: 0,
        revenue_collected_paise: 0,
        revenue_unpaid_paise: 0,
        refunded_paise: 0,
        total_pages: 0,
        bw_pages: 0,
        color_pages: 0,
        duplex_jobs: 0,
        single_jobs: 0,
        avg_order_paise: 0,
        rating_count: 0,
        avg_rating: null as number | null,
      };
      let ratingSum = 0;

      const byCounterMap = new Map<string, {
        branch_id: string; name: string; short_code: string; is_open: boolean;
        jobs: number; completed: number; cancelled: number; failed: number;
        pages: number; bw_pages: number; color_pages: number;
        billed_paise: number; collected_paise: number; unpaid_paise: number;
        upi_paise: number; cash_paise: number; online_paise: number; loyalty_paise: number;
      }>();
      for (const b of allBranches) {
        if (scopedBranchId && String(b.id) !== scopedBranchId) continue;
        const cp = counterPayTotals.get(String(b.id)) || { upi_paise: 0, cash_paise: 0, online_paise: 0, loyalty_paise: 0 };
        byCounterMap.set(String(b.id), {
          branch_id: String(b.id),
          name: String(b.name || "Counter"),
          short_code: String(b.short_code || ""),
          is_open: Boolean(b.is_open),
          jobs: 0, completed: 0, cancelled: 0, failed: 0,
          pages: 0, bw_pages: 0, color_pages: 0,
          billed_paise: 0, collected_paise: 0, unpaid_paise: 0,
          ...cp,
        });
      }

      const byDayMap = new Map<string, { date: string; jobs: number; completed: number; pages: number; billed_paise: number; collected_paise: number }>();
      const bySourceMap = new Map<string, { source_type: string; jobs: number; pages: number; billed_paise: number; collected_paise: number }>();

      for (const o of ordersList) {
        const st = String(o.status || "");
        const bid = String(o.branch_id || "");
        const br = branchById.get(bid);
        const totalP = Math.max(0, Math.round(Number(o.total_paise || 0)));
        const paidP = Math.max(0, Math.round(Number(o.paid_paise || 0)));
        const refP = Math.max(0, Math.round(Number(o.refunded_paise || 0)));
        const pages = Math.max(1, Number(o.page_count || 1)) * Math.max(1, Number(o.copies || 1));
        const isColor = Boolean(o.is_color);
        const isCancelled = st === "CANCELLED";
        const isDone = st === "COMPLETED" || st === "COLLECTED";
        const isFailed = st === "FAILED";

        summary.orders_total += 1;
        summary.refunded_paise += refP;
        if (isDone) summary.orders_completed += 1;
        else if (isCancelled) summary.orders_cancelled += 1;
        else if (isFailed) summary.orders_failed += 1;
        else summary.orders_active += 1;

        if (o.rating != null && Number(o.rating) >= 1 && Number(o.rating) <= 5) {
          ratingSum += Number(o.rating);
          summary.rating_count += 1;
        }

        let ctr = byCounterMap.get(bid);
        if (!ctr) {
          const cp = counterPayTotals.get(bid) || { upi_paise: 0, cash_paise: 0, online_paise: 0, loyalty_paise: 0 };
          ctr = {
            branch_id: bid, name: String(br?.name || "Counter"), short_code: String(br?.short_code || ""), is_open: Boolean(br?.is_open),
            jobs: 0, completed: 0, cancelled: 0, failed: 0, pages: 0, bw_pages: 0, color_pages: 0,
            billed_paise: 0, collected_paise: 0, unpaid_paise: 0, ...cp,
          };
          byCounterMap.set(bid, ctr);
        }
        ctr.jobs += 1;
        if (isDone) ctr.completed += 1;
        if (isCancelled) ctr.cancelled += 1;
        if (isFailed) ctr.failed += 1;

        if (!isCancelled) {
          const unpaidP = Math.max(0, totalP - paidP);
          summary.revenue_billed_paise += totalP;
          summary.revenue_collected_paise += paidP;
          summary.revenue_unpaid_paise += unpaidP;
          summary.total_pages += pages;
          if (isColor) summary.color_pages += pages; else summary.bw_pages += pages;
          if (o.is_duplex) summary.duplex_jobs += 1; else summary.single_jobs += 1;

          ctr.pages += pages;
          if (isColor) ctr.color_pages += pages; else ctr.bw_pages += pages;
          ctr.billed_paise += totalP;
          ctr.collected_paise += paidP;
          ctr.unpaid_paise += unpaidP;

          const dayKey = toIstDate(o.created_at);
          let day = byDayMap.get(dayKey);
          if (!day) { day = { date: dayKey, jobs: 0, completed: 0, pages: 0, billed_paise: 0, collected_paise: 0 }; byDayMap.set(dayKey, day); }
          day.jobs += 1;
          if (isDone) day.completed += 1;
          day.pages += pages;
          day.billed_paise += totalP;
          day.collected_paise += paidP;

          const srcKey = String(o.source_type || "CUSTOMER_UPLOAD");
          let sr = bySourceMap.get(srcKey);
          if (!sr) { sr = { source_type: srcKey, jobs: 0, pages: 0, billed_paise: 0, collected_paise: 0 }; bySourceMap.set(srcKey, sr); }
          sr.jobs += 1;
          sr.pages += pages;
          sr.billed_paise += totalP;
          sr.collected_paise += paidP;
        }
      }

      const validOrderCount = summary.orders_total - summary.orders_cancelled;
      summary.avg_order_paise = validOrderCount > 0 ? Math.round(summary.revenue_billed_paise / validOrderCount) : 0;
      summary.avg_rating = summary.rating_count > 0 ? Number((ratingSum / summary.rating_count).toFixed(2)) : null;

      const byCounter = [...byCounterMap.values()].sort((a, b) => (b.collected_paise - a.collected_paise) || (b.jobs - a.jobs));
      const byDay = [...byDayMap.values()].sort((a, b) => a.date.localeCompare(b.date));
      const bySource = [...bySourceMap.values()].sort((a, b) => (b.billed_paise - a.billed_paise) || (b.jobs - a.jobs));

      const ledger = ordersList.slice(0, 500).map((o) => {
        const ms = orderMethods.get(String(o.id));
        const paymentMethod = !ms || ms.size === 0 ? "—" : (ms.size === 1 ? [...ms][0] : "MIXED");
        const br = branchById.get(String(o.branch_id));
        return {
          id: o.id,
          token_number: o.token_number,
          created_at: o.created_at,
          completed_at: o.completed_at,
          branch_id: o.branch_id,
          branch_name: br?.name || "Counter",
          branch_code: br?.short_code || "",
          customer_name: o.customer_name || "Walk-in",
          file_name: o.file_name || "Document",
          source_type: o.source_type || "CUSTOMER_UPLOAD",
          paper_size: o.paper_size || "A4",
          is_color: Boolean(o.is_color),
          is_duplex: Boolean(o.is_duplex),
          page_count: Math.max(1, Number(o.page_count || 1)),
          copies: Math.max(1, Number(o.copies || 1)),
          subtotal_paise: Math.max(0, Math.round(Number(o.subtotal_paise || 0))),
          discount_paise: Math.max(0, Math.round(Number(o.discount_paise || 0))),
          tax_paise: Math.max(0, Math.round(Number(o.tax_paise || 0))),
          total_paise: Math.max(0, Math.round(Number(o.total_paise || 0))),
          paid_paise: Math.max(0, Math.round(Number(o.paid_paise || 0))),
          payment_status: o.payment_status,
          payment_method: paymentMethod,
          status: o.status,
          assigned_printer: o.assigned_printer || "",
        };
      });

      return json({
        range: {
          from_date: fromDate,
          to_date: toDate,
          scoped_branch_id: scopedBranchId || null,
          can_view_all_counters: isGlobalRole,
          timezone: "Asia/Kolkata",
        },
        counters: isGlobalRole
          ? allBranches
          : allBranches.filter((b) => String(b.id) === scopedBranchId),
        summary,
        payments_by_method: paymentsByMethod,
        by_counter: byCounter,
        by_day: byDay,
        by_source: bySource,
        orders: ledger,
        truncated,
      });
    }

    if (action === "job-approve" || action === "job-retry" || action === "job-cancel") {
      const auth = await requireTenantMember(undefined, ["BUSINESS_OWNER", "BUSINESS_MANAGER", "COUNTER_OPERATOR", "PRINT_TECHNICIAN", "BRANCH_MANAGER"]);
      if ("error" in auth) return auth.error;
      const orderId = String(input.order_id || "");
      const { data: curOrder } = await admin.from("ps_orders").select("id,branch_id,status,reconcile_required").eq("id", orderId).eq("tenant_id", auth.membership.tenant_id).maybeSingle();
      if (!curOrder) return json({ error: "Order not found." }, 404);
      if (!["BUSINESS_OWNER", "BUSINESS_MANAGER"].includes(String(auth.membership.role_code)) && auth.membership.branch_id && curOrder.branch_id !== auth.membership.branch_id) {
        return json({ error: "You can only manage orders on your assigned counter." }, 403);
      }
      if (action === "job-approve" && curOrder.status !== "AWAITING_PAYMENT") {
        return json({ error: `Cannot approve order in status ${curOrder.status}.` }, 409);
      }
      if (action === "job-retry" && !(curOrder.status === "FAILED" || curOrder.reconcile_required)) {
        return json({ error: `Cannot retry order in status ${curOrder.status}.` }, 409);
      }
      if (action === "job-cancel" && ["COMPLETED", "COLLECTED", "CANCELLED"].includes(curOrder.status)) {
        return json({ error: `Cannot cancel order in status ${curOrder.status}.` }, 409);
      }
      const nextStatus = action === "job-cancel" ? "CANCELLED" : "QUEUED";
      const { data: updated, error } = await admin.from("ps_orders").update({
        status: nextStatus, last_error: null, reconcile_required: false, updated_at: new Date().toISOString(),
      }).eq("id", curOrder.id).eq("tenant_id", auth.membership.tenant_id).select("*").single();
      if (error || !updated) return json({ error: "Order update failed." }, 500);
      await notifyOrderUpdate({
        tenantId: auth.membership.tenant_id,
        branchId: updated.branch_id,
        orderId: updated.id,
        trackingHash: updated.tracking_token_hash,
        ev: action === "job-cancel" ? "JOB_CANCELLED" : action === "job-retry" ? "JOB_RETRIED" : "JOB_APPROVED",
        status: updated.status,
        paymentStatus: updated.payment_status,
      });
      return json({ ok: true, order: updated });
    }

    if (action === "order-record-payment") {
      const auth = await requireTenantMember(undefined, ["BUSINESS_OWNER", "BUSINESS_MANAGER", "COUNTER_OPERATOR", "ACCOUNTANT", "BRANCH_MANAGER"]);
      if ("error" in auth) return auth.error;
      const orderId = String(input.order_id || "");
      const amount = Math.floor(Number(input.amount_paise));
      const method = String(input.method || "CASH").toUpperCase();
      if (!["CASH", "UPI"].includes(method) || !Number.isFinite(amount) || amount <= 0) return json({ error: "Invalid payment." }, 400);
      const { data: ordChk } = await admin.from("ps_orders").select("branch_id,tracking_token_hash").eq("id", orderId).eq("tenant_id", auth.membership.tenant_id).maybeSingle();
      if (!["BUSINESS_OWNER", "BUSINESS_MANAGER", "ACCOUNTANT"].includes(String(auth.membership.role_code)) && auth.membership.branch_id) {
        if (!ordChk) return json({ error: "Order not found." }, 404);
        if (ordChk.branch_id !== auth.membership.branch_id) {
          return json({ error: "You can only record payments on your assigned counter." }, 403);
        }
      }
      const { data: payRes, error: payErr } = await admin.rpc("ps_record_order_payment", {
        p_tenant_id: auth.membership.tenant_id,
        p_order_id: orderId,
        p_method: method,
        p_amount_paise: amount,
        p_idempotency_key: input.idempotency_key ? String(input.idempotency_key).slice(0, 120) : null,
        p_recorded_by: auth.user.id,
      });
      if (payErr) return json({ error: payErr.message }, 500);
      if (!payRes?.ok) return json({ error: payRes?.error || "Payment failed." }, Number(payRes?.code) || 400);
      if (!payRes.duplicate) {
        await notifyOrderUpdate({
          tenantId: auth.membership.tenant_id,
          branchId: ordChk?.branch_id || null,
          orderId,
          trackingHash: ordChk?.tracking_token_hash || null,
          ev: "PAYMENT_RECORDED",
          status: payRes.status,
          paymentStatus: payRes.payment_status,
        });
      }
      return json({ ok: true, duplicate: Boolean(payRes.duplicate), payment_status: payRes.payment_status, status: payRes.status });
    }

    if (action === "quick-bill-create") {
      const auth = await requireTenantMember(undefined, ["BUSINESS_OWNER", "BUSINESS_MANAGER", "COUNTER_OPERATOR", "ACCOUNTANT", "BRANCH_MANAGER"]);
      if ("error" in auth) return auth.error;
      const tid = auth.membership.tenant_id;
      const isGlobalRole = ["BUSINESS_OWNER", "BUSINESS_MANAGER", "ACCOUNTANT"].includes(String(auth.membership.role_code));
      const reqBranchId = input.branch_id ? String(input.branch_id).trim() : "";
      const targetBranchId = (!isGlobalRole && auth.membership.branch_id)
        ? String(auth.membership.branch_id)
        : reqBranchId;

      if (!targetBranchId) return json({ error: "Select a counter first." }, 400);
      const { data: branch } = await admin.from("ps_branches")
        .select("id,tenant_id,name,short_code")
        .eq("id", targetBranchId).eq("tenant_id", tid).maybeSingle();
      if (!branch) return json({ error: "Counter not found in your shop." }, 404);

      const allowedSources = new Set(["COUNTER_PHOTOCOPY", "COUNTER_ORDER", "PASSPORT_PHOTO", "ID_CARD", "PDF_UTILITY"]);
      const sourceType = allowedSources.has(String(input.source_type || "").toUpperCase())
        ? String(input.source_type).toUpperCase()
        : "COUNTER_ORDER";
      const itemLabel = String(input.service_label || "Walk-in Service").trim().slice(0, 80) || "Walk-in Service";
      const qty = Math.max(1, Math.min(5000, Math.floor(Number(input.qty) || 1)));
      const unitPaise = Math.max(1, Math.min(100000_00, Math.round(Number(input.unit_paise) || 0)));
      const discountPaise = Math.max(0, Math.round(Number(input.discount_paise) || 0));
      const subtotalPaise = qty * unitPaise;
      if (!Number.isFinite(subtotalPaise) || subtotalPaise <= 0) return json({ error: "Enter a valid quantity and rate." }, 400);
      if (discountPaise >= subtotalPaise) return json({ error: "Discount must be less than subtotal." }, 400);
      const totalPaise = subtotalPaise - discountPaise;

      const payMethod = String(input.payment_method || "CASH").toUpperCase();
      if (!["CASH", "UPI", "UNPAID"].includes(payMethod)) return json({ error: "Invalid payment method." }, 400);

      const isColor = Boolean(input.is_color);
      const isDuplex = Boolean(input.is_duplex);
      const paperSize = ["A4", "A3", "LEGAL", "LETTER", "PHOTO"].includes(String(input.paper_size || "A4").toUpperCase())
        ? String(input.paper_size || "A4").toUpperCase()
        : "A4";
      const customerName = input.customer_name ? String(input.customer_name).trim().slice(0, 80) : "Walk-in Customer";
      const customerPhone = input.customer_phone ? String(input.customer_phone).trim().slice(0, 20) : null;
      const note = input.note ? String(input.note).trim().slice(0, 240) : null;
      const idempKey = input.idempotency_key ? String(input.idempotency_key).trim().slice(0, 120) : null;

      if (idempKey) {
        const { data: dup } = await admin.from("ps_orders")
          .select("id,token_number,status,payment_status,total_paise,paid_paise,file_name,customer_name,customer_phone")
          .eq("branch_id", branch.id).eq("idempotency_key", idempKey).maybeSingle();
        if (dup) return json({ ok: true, duplicate: true, order: dup });
      }

      const orderId = crypto.randomUUID();
      const trackingToken = randomToken("trk_");
      const trackingHash = await sha256Hex(trackingToken);
      const { data: tokenNo } = await admin.rpc("ps_next_token_number", { p_branch_id: branch.id });
      const nowIso = new Date().toISOString();

      const { data: inserted, error: insErr } = await admin.from("ps_orders").insert({
        id: orderId,
        tenant_id: tid,
        branch_id: branch.id,
        token_number: tokenNo || `W-${Date.now().toString().slice(-4)}`,
        tracking_token_hash: trackingHash,
        tracking_expires_at: new Date(Date.now() + 72 * 3600000).toISOString(),
        idempotency_key: idempKey,
        source_type: sourceType,
        customer_name: customerName,
        customer_phone: customerPhone,
        status: "COMPLETED",
        payment_status: "UNPAID",
        file_name: `${itemLabel} (Walk-in)`,
        mime_type: null,
        byte_size: 0,
        page_count: Math.min(500, qty),
        storage_path: null,
        is_color: isColor,
        is_duplex: isDuplex,
        copies: qty > 500 ? Math.min(500, Math.ceil(qty / 500)) : 1,
        paper_size: paperSize,
        orientation: "portrait",
        page_range: "all",
        page_scaling: "fit",
        service_keys: [itemLabel.toLowerCase().replace(/[^a-z0-9]+/g, "_").slice(0, 32)],
        subtotal_paise: subtotalPaise,
        discount_paise: discountPaise,
        tax_paise: 0,
        total_paise: totalPaise,
        paid_paise: 0,
        pricing_snapshot: {
          quick_bill: true,
          service_label: itemLabel,
          qty,
          unit_paise: unitPaise,
          discount_paise: discountPaise,
          total_paise: totalPaise,
        },
        note,
        completed_at: nowIso,
      }).select("id,token_number,branch_id,source_type,customer_name,customer_phone,status,payment_status,file_name,page_count,copies,paper_size,is_color,is_duplex,total_paise,paid_paise,created_at,completed_at").single();
      if (insErr || !inserted) return json({ error: insErr?.message || "Failed to save quick bill." }, 500);

      let finalPaymentStatus = "UNPAID";
      let finalPaidPaise = 0;
      if (payMethod === "CASH" || payMethod === "UPI") {
        const { data: payRes, error: payErr } = await admin.rpc("ps_record_order_payment", {
          p_tenant_id: tid,
          p_order_id: orderId,
          p_method: payMethod,
          p_amount_paise: totalPaise,
          p_idempotency_key: idempKey ? `${idempKey}:pay` : `qb:${orderId}:pay`,
          p_recorded_by: auth.user.id,
        });
        if (!payErr && payRes?.ok) {
          finalPaymentStatus = String(payRes.payment_status || "PAID");
          finalPaidPaise = Number(payRes.paid_paise ?? totalPaise);
        }
      }

      await admin.from("ps_order_events").insert({
        tenant_id: tid,
        order_id: orderId,
        actor_user_id: auth.user.id,
        event_type: "QUICK_BILL_CREATED",
        from_status: null,
        to_status: "COMPLETED",
        detail: { service_label: itemLabel, qty, unit_paise: unitPaise, discount_paise: discountPaise, total_paise: totalPaise, method: payMethod },
      });

      await notifyOrderUpdate({
        tenantId: tid,
        branchId: branch.id,
        orderId,
        trackingHash,
        ev: "QUICK_BILL_CREATED",
        status: "COMPLETED",
        paymentStatus: finalPaymentStatus,
      });

      return json({
        ok: true,
        order: { ...inserted, payment_status: finalPaymentStatus, paid_paise: finalPaidPaise, payment_method: payMethod },
      }, 201);
    }

    if (action === "subscription-request-upgrade") {
      const auth = await requireTenantMember(String(input.tenant_id || ""), ["BUSINESS_OWNER"]);
      if ("error" in auth) return auth.error;
      const planId = String(input.plan_id || "starter");
      const cycle = String(input.billing_cycle || "MONTHLY").toUpperCase() === "YEARLY" ? "YEARLY" : "MONTHLY";
      const { data: plan } = await admin.from("ps_plans").select("*").eq("id", planId).eq("is_active", true).single();
      if (!plan) return json({ error: "Plan not found." }, 404);
      const amount = cycle === "YEARLY" ? Number(plan.price_yearly_paise) : Number(plan.price_monthly_paise);
      const invNo = `SUB-${new Date().getFullYear()}-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
      const { data: inv, error } = await admin.from("ps_subscription_invoices").insert({
        tenant_id: auth.membership.tenant_id, plan_id: plan.id, billing_cycle: cycle,
        invoice_number: invNo, amount_paise: amount, status: "PENDING", created_by: auth.user.id,
      }).select("*").single();
      if (error) return json({ error: error.message }, 500);
      return json({ invoice: inv }, 201);
    }

    // ─────────────────────────────────────────────────────────────────────────
    // 4. PLATFORM SUPER ADMIN (YOU — isolated in ps_platform_admins!)
    //    Strictly NO default access to private customer documents/files!
    // ─────────────────────────────────────────────────────────────────────────
    if (action === "admin-overview") {
      const sa = await requirePlatformAdmin(true);
      if ("error" in sa) return sa.error;
      const [{ data: tenants }, { data: plans }, { data: branches }, { data: staffRows }] = await Promise.all([
        admin.from("ps_tenants").select("id,status,plan_id,billing_cycle,monthly_jobs_used"),
        admin.from("ps_plans").select("id,price_monthly_paise,price_yearly_paise"),
        admin.from("ps_branches").select("id,is_open"),
        admin.from("ps_tenant_users").select("tenant_id,user_id,is_active"),
      ]);
      const planMap = new Map((plans || []).map((p) => [p.id, p]));
      const counts: Record<string, number> = { TOTAL: 0, TRIAL: 0, ACTIVE: 0, PAST_DUE: 0, SUSPENDED: 0, CANCELLED: 0 };
      let jobsThisMonth = 0, mrrPaise = 0;
      for (const t of tenants || []) {
        counts.TOTAL++; counts[t.status] = (counts[t.status] || 0) + 1;
        jobsThisMonth += Number(t.monthly_jobs_used || 0);
        if (t.status === "ACTIVE") {
          const p = planMap.get(t.plan_id);
          if (p) mrrPaise += t.billing_cycle === "YEARLY" ? Math.round(Number(p.price_yearly_paise) / 12) : Number(p.price_monthly_paise);
        }
      }
      const countersTotal = (branches || []).length;
      const countersOpen = (branches || []).filter((b) => Boolean(b.is_open)).length;
      const activeStaffKeys = new Set((staffRows || []).filter((r) => Boolean(r.is_active)).map((r) => `${r.tenant_id}:${r.user_id}`));
      return json({
        counts,
        jobs_this_month: jobsThisMonth,
        mrr_paise: mrrPaise,
        counters_total: countersTotal,
        counters_open: countersOpen,
        staff_active: activeStaffKeys.size,
        currency: "INR",
        admin_email: sa.user.email,
      });
    }

    if (action === "admin-tenants-list") {
      const sa = await requirePlatformAdmin(true);
      if ("error" in sa) return sa.error;
      const [{ data: tenants }, { data: agents }, { data: staffRows }] = await Promise.all([
        admin.from("ps_tenants").select("*, ps_plans(name,max_jobs_per_month,max_branches,max_staff,features), ps_branches(id,name,short_code,is_open,created_at)").order("created_at", { ascending: false }).limit(200),
        admin.from("ps_agent_keys").select("tenant_id,branch_id,label,key_prefix,last_seen_at,last_version").is("revoked_at", null),
        admin.from("ps_tenant_users").select("id,tenant_id,user_id,branch_id,role_code,full_name,is_active,created_at").order("created_at", { ascending: true }),
      ]);
      const branchAgentMap = new Map<string, { label: string; key_prefix: string; last_seen_at: string | null; last_version: string | null }>();
      const lastSeenMap = new Map<string, { last_seen_at: string; last_version: string | null }>();
      for (const a of agents || []) {
        if (a.branch_id) {
          const prevBr = branchAgentMap.get(a.branch_id);
          const prevTs = prevBr?.last_seen_at ? Date.parse(prevBr.last_seen_at) : 0;
          const curTs = a.last_seen_at ? Date.parse(a.last_seen_at) : 0;
          if (!prevBr || curTs >= prevTs) {
            branchAgentMap.set(a.branch_id, {
              label: a.label || "Counter PC",
              key_prefix: a.key_prefix || "",
              last_seen_at: a.last_seen_at || null,
              last_version: a.last_version || null,
            });
          }
        }
        if (a.last_seen_at) {
          const prev = lastSeenMap.get(a.tenant_id);
          if (!prev || Date.parse(a.last_seen_at) > Date.parse(prev.last_seen_at)) {
            lastSeenMap.set(a.tenant_id, { last_seen_at: a.last_seen_at, last_version: a.last_version || null });
          }
        }
      }
      const staffByTenant = new Map<string, Array<{ id: string; user_id: string; branch_id: string | null; role_code: string; full_name: string | null; is_active: boolean }>>();
      for (const s of staffRows || []) {
        const list = staffByTenant.get(s.tenant_id) || [];
        list.push({
          id: s.id,
          user_id: s.user_id,
          branch_id: s.branch_id || null,
          role_code: s.role_code,
          full_name: s.full_name || null,
          is_active: Boolean(s.is_active),
        });
        staffByTenant.set(s.tenant_id, list);
      }
      const nowMs = Date.now();
      return json({
        tenants: (tenants || []).map((t) => {
          const tRec = t as Record<string, unknown>;
          const p = tRec.ps_plans as { features?: unknown; max_branches?: number; max_staff?: number } | null;
          const rawBranches = Array.isArray(tRec.ps_branches) ? (tRec.ps_branches as Array<Record<string, unknown>>) : [];
          const sortedBranches = [...rawBranches]
            .sort((a, b) => String(a.created_at || "").localeCompare(String(b.created_at || "")))
            .map((br) => ({
              id: br.id,
              name: br.name,
              short_code: br.short_code,
              is_open: Boolean(br.is_open),
              agent: branchAgentMap.get(String(br.id)) || null,
            }));
          const tStaff = staffByTenant.get(t.id) || [];
          const activeStaffCount = new Set(tStaff.filter((s) => s.is_active).map((s) => s.user_id)).size;
          const openCounters = sortedBranches.filter((b) => b.is_open).length;
          const onlineAgents = sortedBranches.filter((b) => b.agent?.last_seen_at && (nowMs - Date.parse(b.agent.last_seen_at)) < 120000).length;
          return {
            ...t,
            ps_branches: sortedBranches,
            staff: tStaff.map(({ user_id: _uid, ...pub }) => pub),
            counter_stats: {
              total: sortedBranches.length,
              open: openCounters,
              online_agents: onlineAgents,
              max: Math.max(1, Number(p?.max_branches || 1)),
            },
            staff_stats: {
              active: activeStaffCount,
              total: tStaff.length,
              max: Math.max(1, Number(p?.max_staff || 2)),
            },
            effective_features: resolveEffectiveFeatures(p?.features, tRec.feature_overrides),
            agent: lastSeenMap.get(t.id) || null,
          };
        }),
      });
    }

    if (action === "admin-tenant-renew") {
      const sa = await requirePlatformAdmin(false);
      if ("error" in sa) return sa.error;
      const tenantId = String(input.tenant_id || "");
      const daysRaw = Number(input.days ?? 30);
      const days = Number.isFinite(daysRaw) ? Math.max(1, Math.min(1825, Math.floor(daysRaw))) : 30;
      const { data: cur, error: cErr } = await admin.from("ps_tenants").select("*").eq("id", tenantId).single();
      if (cErr || !cur) return json({ error: "Shop not found." }, 404);

      const planId = String(input.plan_id || cur.plan_id || "starter");
      const { data: plan } = await admin.from("ps_plans").select("*").eq("id", planId).single();
      if (!plan) return json({ error: "Selected plan not found." }, 404);

      const cycle = days >= 300 || String(input.billing_cycle || "").toUpperCase() === "YEARLY" ? "YEARLY" : "MONTHLY";
      const defaultAmt = cycle === "YEARLY" ? Number(plan.price_yearly_paise) : Math.round(Number(plan.price_monthly_paise) * Math.max(1, Math.round(days / 30)));
      const amountPaise = input.amount_paise !== undefined && input.amount_paise !== "" && Number.isFinite(Number(input.amount_paise))
        ? Math.max(0, Math.floor(Number(input.amount_paise)))
        : defaultAmt;

      const curEndStr = cur.status === "TRIAL" ? cur.trial_ends_at : cur.subscription_ends_at;
      const curEndMs = curEndStr ? Date.parse(String(curEndStr)) : 0;
      const baseMs = Math.max(Date.now(), Number.isFinite(curEndMs) ? curEndMs : 0);
      const nowIso = new Date().toISOString();
      const endIso = new Date(baseMs + days * 86400000).toISOString();

      const { data: updated, error: uErr } = await admin.from("ps_tenants").update({
        plan_id: plan.id,
        billing_cycle: cycle,
        status: "ACTIVE",
        subscription_started_at: cur.subscription_started_at || nowIso,
        subscription_ends_at: endIso,
        updated_at: nowIso,
      }).eq("id", tenantId).select("*").single();
      if (uErr) return json({ error: uErr.message }, 500);

      const invNo = `REN-${new Date().getFullYear()}-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
      const provRef = String(input.provider_ref || `RENEW-${Date.now()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`).slice(0, 80);
      const { data: invoice, error: iErr } = await admin.from("ps_subscription_invoices").insert({
        tenant_id: tenantId, plan_id: plan.id, billing_cycle: cycle,
        invoice_number: invNo, amount_paise: amountPaise, status: "PAID",
        provider: "MANUAL", provider_ref: provRef,
        paid_at: nowIso, period_start: new Date(baseMs).toISOString(), period_end: endIso,
        created_by: sa.user.id,
      }).select("*").single();
      if (iErr) return json({ error: iErr.message }, iErr.code === "23505" ? 409 : 500);

      await audit(tenantId, sa.user.id, "SUPER_ADMIN_RENEWED", "tenant", tenantId, {
        plan_id: plan.id, days, amount_paise: amountPaise, subscription_ends_at: endIso, invoice_number: invNo,
      }, input.note ? String(input.note).slice(0, 200) : undefined);

      return json({ ok: true, tenant: updated, invoice, renewed_until: endIso });
    }

    if (action === "admin-tenant-update") {
      const sa = await requirePlatformAdmin(false);
      if ("error" in sa) return sa.error;
      const tenantId = String(input.tenant_id || "");
      const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
      if (input.status) patch.status = String(input.status).toUpperCase();
      if (input.plan_id) patch.plan_id = String(input.plan_id);
      if (input.custom_job_quota !== undefined) patch.custom_job_quota = input.custom_job_quota === null ? null : Math.max(1, Number(input.custom_job_quota));
      if (input.feature_overrides !== undefined) {
        patch.feature_overrides = input.feature_overrides === null ? {} : sanitizeFeatureMap(input.feature_overrides);
      }
      if (input.extend_days) {
        const { data: cur } = await admin.from("ps_tenants").select("status,trial_ends_at,subscription_ends_at").eq("id", tenantId).single();
        const baseMs = Math.max(Date.now(), Date.parse(String(cur?.status === "TRIAL" ? cur?.trial_ends_at : cur?.subscription_ends_at || 0)) || Date.now());
        const nextIso = new Date(baseMs + Number(input.extend_days) * 86400000).toISOString();
        if ((patch.status || cur?.status) === "TRIAL") patch.trial_ends_at = nextIso;
        else patch.subscription_ends_at = nextIso;
      }
      const { data: updated, error } = await admin.from("ps_tenants").update(patch).eq("id", tenantId).select("*").single();
      if (error) return json({ error: error.message }, 400);
      await audit(tenantId, sa.user.id, "SUPER_ADMIN_TENANT_UPDATE", "tenant", tenantId, patch, input.reason ? String(input.reason) : undefined);
      return json({ tenant: updated });
    }

    if (action === "admin-plans-list") {
      const sa = await requirePlatformAdmin(true);
      let q = admin.from("ps_plans").select("*").order("sort_order");
      if ("error" in sa) {
        q = q.eq("is_active", true).eq("is_public", true);
      }
      const { data: plans, error } = await q;
      if (error) return json({ error: error.message }, 500);
      return json({ plans: plans || [] });
    }

    if (action === "admin-plan-upsert") {
      const sa = await requirePlatformAdmin(false);
      if ("error" in sa) return sa.error;
      const p = input.plan as Record<string, unknown>;
      const planId = String(p.id);
      const { data: existingPlan } = await admin.from("ps_plans").select("features").eq("id", planId).maybeSingle();
      const prevFeatures = (existingPlan?.features && typeof existingPlan.features === "object")
        ? existingPlan.features as Record<string, unknown>
        : {};
      const nextFeatures = p.features !== undefined
        ? { ...prevFeatures, ...sanitizeFeatureMap(p.features) }
        : prevFeatures;
      const { data, error } = await admin.from("ps_plans").upsert({
        id: planId, name: String(p.name), description: p.description || null,
        price_monthly_paise: Math.max(0, Number(p.price_monthly_paise) || 0),
        price_yearly_paise: Math.max(0, Number(p.price_yearly_paise) || 0),
        max_branches: Math.max(1, Number(p.max_branches) || 1),
        max_staff: Math.max(1, Number(p.max_staff) || 2),
        max_printers: Math.max(1, Number(p.max_printers) || 2),
        max_jobs_per_month: Math.max(1, Number(p.max_jobs_per_month) || 500),
        features: nextFeatures,
        is_public: p.is_public !== false, is_active: p.is_active !== false, updated_at: new Date().toISOString(),
      }).select("*").single();
      if (error) return json({ error: error.message }, 400);
      return json({ plan: data });
    }

    if (action === "admin-invoices-list") {
      const sa = await requirePlatformAdmin(false);
      if ("error" in sa) return sa.error;
      const { data } = await admin.from("ps_subscription_invoices").select("*, ps_tenants(name,slug)").order("created_at", { ascending: false }).limit(200);
      return json({ invoices: data || [] });
    }

    if (action === "admin-invoice-mark-paid" || action === "payment-webhook") {
      let invId = "";
      let providerRef = "";
      let actorId: string | null = null;

      if (action === "payment-webhook") {
        if (!webhookSecret) return json({ error: "Webhook secret not configured." }, 503);
        const sig = req.headers.get("x-printsetu-signature") || "";
        if (!(await verifyHmacSha256(rawBody, sig, webhookSecret))) return json({ error: "Invalid webhook signature." }, 401);
        invId = String(input.invoice_id || "");
        providerRef = String(input.provider_ref || "");
      } else {
        const sa = await requirePlatformAdmin(false);
        if ("error" in sa) return sa.error;
        invId = String(input.invoice_id || "");
        providerRef = String(input.provider_ref || `MANUAL-${Date.now()}`);
        actorId = sa.user.id;
      }

      const { data: inv } = await admin.from("ps_subscription_invoices").select("*").eq("id", invId).single();
      if (!inv) return json({ error: "Invoice not found." }, 404);
      if (inv.status === "PAID") return json({ duplicate: true, ok: true });

      const days = inv.billing_cycle === "YEARLY" ? 365 : 30;
      const start = new Date();
      const end = new Date(start.getTime() + days * 86400000);
      const { error: invErr } = await admin.from("ps_subscription_invoices").update({
        status: "PAID", provider_ref: providerRef, paid_at: start.toISOString(),
        period_start: start.toISOString(), period_end: end.toISOString(), updated_at: start.toISOString(),
      }).eq("id", inv.id).eq("status", "PENDING");
      if (invErr) return json({ error: invErr.message }, invErr.code === "23505" ? 409 : 500);
      const { error: tenErr } = await admin.from("ps_tenants").update({
        plan_id: inv.plan_id, billing_cycle: inv.billing_cycle, status: "ACTIVE",
        subscription_started_at: start.toISOString(), subscription_ends_at: end.toISOString(), updated_at: start.toISOString(),
      }).eq("id", inv.tenant_id);
      if (tenErr) return json({ error: tenErr.message }, 500);
      await audit(inv.tenant_id, actorId, "SUBSCRIPTION_ACTIVATED", "subscription_invoice", inv.id, { plan_id: inv.plan_id, period_end: end.toISOString(), provider_ref: providerRef });
      return json({ ok: true, activated_until: end.toISOString() });
    }

    if (action === "cleanup-expired-files") {
      const provided = (req.headers.get("x-cleanup-secret") || "").trim();
      let authorized = false;
      if (cleanupSecret && provided) {
        const a = await sha256Hex(provided);
        const b = await sha256Hex(cleanupSecret);
        let diff = 0;
        for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
        authorized = diff === 0;
      }
      if (!authorized) {
        const sa = await requirePlatformAdmin(false);
        if ("error" in sa) return sa.error;
      }
      const deleted = await purgeExpiredFiles({ limit: Number(input.limit) || 100 });
      return json({ ok: true, deleted_count: deleted });
    }

    // ─────────────────────────────────────────────────────────────────────────
    // 5. WEBSITE PURCHASE / UPGRADE REQUESTS (leads inbox for Super Admin)
    // ─────────────────────────────────────────────────────────────────────────
    if (action === "purchase-request-create") {
      const ipRl = await checkRateLimit(`purchase_req:ip:${clientIp}`, 6, 600);
      if (!ipRl.allowed) return json({ error: "Too many requests from this network. Please wait a few minutes and try again." }, 429);

      const shopName = String(input.shop_name || "").trim().slice(0, 100);
      const city = String(input.city || "").trim().slice(0, 80) || null;
      const phoneRaw = String(input.contact_phone || "").trim();
      const phoneDigits = phoneRaw.replace(/\D/g, "");
      const emailRaw = String(input.contact_email || "").trim().toLowerCase().slice(0, 120);
      const email = emailRaw ? emailRaw : null;
      const notes = String(input.notes || "").trim().slice(0, 500) || null;
      const cycle = String(input.billing_cycle || "MONTHLY").toUpperCase() === "YEARLY" ? "YEARLY" : "MONTHLY";
      const counters = Math.min(100, Math.max(1, Math.floor(Number(input.counters_needed) || 1)));
      const planId = String(input.plan_id || "pro").trim().slice(0, 60);

      if (shopName.length < 2) return json({ error: "Please enter your shop name." }, 400);
      if (phoneDigits.length < 7 || phoneDigits.length > 15) return json({ error: "Please enter a valid phone / WhatsApp number." }, 400);
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json({ error: "Please enter a valid email address." }, 400);

      const { data: plan } = await admin.from("ps_plans")
        .select("id,name,price_monthly_paise,price_yearly_paise")
        .eq("id", planId).eq("is_active", true).eq("is_public", true).maybeSingle();
      if (!plan) return json({ error: "Selected plan is not available." }, 400);

      const quotedPaise = cycle === "YEARLY" ? Number(plan.price_yearly_paise || 0) : Number(plan.price_monthly_paise || 0);
      const reqCode = `REQ-${new Date().getFullYear()}-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;

      const { data: created, error } = await admin.from("ps_purchase_requests").insert({
        request_code: reqCode,
        shop_name: shopName,
        city,
        contact_phone: phoneRaw.slice(0, 24),
        contact_email: email,
        plan_id: plan.id,
        plan_name: plan.name,
        billing_cycle: cycle,
        counters_needed: counters,
        quoted_amount_paise: quotedPaise,
        notes,
        status: "NEW",
        source: String(input.source || "website").slice(0, 32),
      }).select("id,request_code,shop_name,plan_name,billing_cycle,counters_needed,quoted_amount_paise,status,created_at").single();

      if (error || !created) return json({ error: error?.message || "Could not save your request." }, 500);
      return json({ ok: true, request: created }, 201);
    }

    if (action === "admin-purchase-requests-list") {
      const sa = await requirePlatformAdmin(true);
      if ("error" in sa) return sa.error;
      const { data: rows, error } = await admin.from("ps_purchase_requests")
        .select("*")
        .order("created_at", { ascending: false })
        .limit(200);
      if (error) return json({ error: error.message }, 500);
      const counts = { TOTAL: 0, NEW: 0, CONTACTED: 0, CONVERTED: 0, CLOSED: 0 };
      for (const r of rows || []) {
        counts.TOTAL++;
        const st = String(r.status || "NEW") as keyof typeof counts;
        if (st in counts) counts[st]++;
      }
      return json({ requests: rows || [], counts });
    }

    if (action === "admin-purchase-request-update") {
      const sa = await requirePlatformAdmin(false);
      if ("error" in sa) return sa.error;
      const reqId = String(input.request_id || "").trim();
      if (!reqId) return json({ error: "request_id is required." }, 400);
      const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
      if (input.status !== undefined) {
        const nextStatus = String(input.status).toUpperCase();
        if (!["NEW", "CONTACTED", "CONVERTED", "CLOSED"].includes(nextStatus)) {
          return json({ error: "Invalid request status." }, 400);
        }
        patch.status = nextStatus;
      }
      if (input.admin_reply !== undefined) {
        patch.admin_reply = String(input.admin_reply || "").trim().slice(0, 1000) || null;
        patch.replied_at = new Date().toISOString();
        patch.replied_by = sa.user.id;
      }
      const { data: updated, error } = await admin.from("ps_purchase_requests")
        .update(patch).eq("id", reqId).select("*").maybeSingle();
      if (error) return json({ error: error.message }, 500);
      if (!updated) return json({ error: "Purchase request not found." }, 404);
      return json({ ok: true, request: updated });
    }

    // ─────────────────────────────────────────────────────────────────────────
    // 6. PUBLIC WEBSITE CONTACT SETTINGS (managed by Super Admin)
    // ─────────────────────────────────────────────────────────────────────────
    const DEFAULT_SITE_CONTACT = {
      enabled: true,
      button_label: "Contact Us",
      phone: "",
      whatsapp: "",
      email: "",
      address: "",
      hours: "Mon–Sat · 9:00 AM – 8:00 PM",
      note: "Reach out for setup assistance, pricing questions, or multi-branch plans.",
    };

    if (action === "site-contact-get") {
      const { data: row } = await admin.from("ps_site_settings").select("value,updated_at").eq("key", "contact").maybeSingle();
      const raw = (row?.value && typeof row.value === "object") ? (row.value as Record<string, unknown>) : {};
      return json({
        contact: {
          enabled: typeof raw.enabled === "boolean" ? raw.enabled : DEFAULT_SITE_CONTACT.enabled,
          button_label: String(raw.button_label || DEFAULT_SITE_CONTACT.button_label).slice(0, 30),
          phone: String(raw.phone || "").slice(0, 24),
          whatsapp: String(raw.whatsapp || "").slice(0, 24),
          email: String(raw.email || "").slice(0, 120),
          address: String(raw.address || "").slice(0, 240),
          hours: String(raw.hours || "").slice(0, 80),
          note: String(raw.note || "").slice(0, 240),
        },
        updated_at: row?.updated_at || null,
      });
    }

    if (action === "admin-site-contact-update") {
      const sa = await requirePlatformAdmin(false);
      if ("error" in sa) return sa.error;
      const email = String(input.email || "").trim().toLowerCase().slice(0, 120);
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return json({ error: "Please enter a valid support email address." }, 400);
      }
      const contact = {
        enabled: input.enabled !== false,
        button_label: String(input.button_label || "Contact Us").trim().slice(0, 30) || "Contact Us",
        phone: String(input.phone || "").trim().slice(0, 24),
        whatsapp: String(input.whatsapp || "").trim().slice(0, 24),
        email,
        address: String(input.address || "").trim().slice(0, 240),
        hours: String(input.hours || "").trim().slice(0, 80),
        note: String(input.note || "").trim().slice(0, 240),
      };
      const { error } = await admin.from("ps_site_settings").upsert({
        key: "contact",
        value: contact,
        updated_at: new Date().toISOString(),
        updated_by: sa.user.id,
      }, { onConflict: "key" });
      if (error) return json({ error: error.message }, 500);
      return json({ ok: true, contact });
    }

    return json({ error: `Unknown action: ${action}` }, 400);
  } catch (err) {
    return json({ error: (err as Error).message || "Internal error." }, 500);
  }
});
