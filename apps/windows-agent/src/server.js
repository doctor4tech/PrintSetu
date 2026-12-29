import http from "node:http";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync, rmSync, unlinkSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  AppError,
  DEFAULT_ROLE_TEMPLATES,
  PERMISSIONS as P,
  ROLES,
  canTransitionOrderState,
  normalizeIndianPhone,
} from "@printsetu/shared-types";
import {
  calculateOrderPrice,
  countDocumentPages,
  DEFAULT_PRICING_CONFIG,
} from "@printsetu/pricing-engine";
import {
  MockPrintDriver,
  WindowsPrintDriver,
  choosePrinterForJob,
  isPrinterCompatible,
  isVirtualPrinter,
} from "@printsetu/print-engine";
import {
  assertDelegationAllowed,
  assertPermission,
  assertSeparationOfDuties,
  generateOpaqueToken,
  generateOtpCode,
  hashPassword,
  hashToken,
  resolveEffectivePermissions,
  verifyPassword,
  verifyWebhookSignature,
} from "@printsetu/authentication";
import {
  appendAuditLog,
  checkDatabaseIntegrity,
  createVerifiedBackup,
  getDefaultBranchPricingJson,
  openDatabase,
  seedDefaultExtraServices,
  verifyAuditChain,
  withTransaction,
} from "@printsetu/database";
import {
  PASSPORT_PHOTO_PRESETS,
  SIGNATURE_CAPABILITY_NOTICE,
  calculatePassportSheetLayout,
  renderIdCardPdf,
  validateUploadFile,
} from "@printsetu/document-processing";
import { CloudSyncWorker, reconcileInterruptedJobs } from "@printsetu/synchronization";

import {
  applyCorsHeaders,
  createRateLimiter,
  csvEscape,
  readJsonBody,
  sendError,
  sendJson,
  serveStaticFile,
  setSecurityHeaders,
} from "./helpers.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "../../..");
const CUSTOMER_PORTAL_DIR = join(REPO_ROOT, "apps/customer-portal");
const ADMIN_PORTAL_DIR = join(REPO_ROOT, "apps/admin-portal");

function readStampedVersion() {
  try {
    const p = resolve(__dirname, "../app-version.json");
    if (existsSync(p)) {
      const meta = JSON.parse(readFileSync(p, "utf8"));
      if (meta && typeof meta.version === "string" && meta.version.trim()) return meta.version.trim();
    }
  } catch {}
  return "0.1.0";
}

export const AGENT_VERSION = readStampedVersion();
const DEFAULT_UPDATE_FEED_URL = "https://doctor4tech.github.io/PrintSetu/latest-version.json";

function compareVersions(a, b) {
  const pa = String(a || "0").replace(/^v/i, "").split(/[^0-9]+/).filter(Boolean).map(Number);
  const pb = String(b || "0").replace(/^v/i, "").split(/[^0-9]+/).filter(Boolean).map(Number);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const da = pa[i] || 0;
    const db = pb[i] || 0;
    if (da > db) return 1;
    if (da < db) return -1;
  }
  return 0;
}

export function createPrintSetuServer(options = {}) {
  const dataDir = resolve(options.dataDir || process.env.PRINTSETU_DATA_DIR || join(REPO_ROOT, "data"));
  const uploadsDir = join(dataDir, "uploads");
  const backupDir = resolve(options.backupDir || process.env.PRINTSETU_BACKUP_DIR || join(dataDir, "backups"));
  const updatesDir = join(dataDir, "updates");
  const dbPath = options.dbPath || join(dataDir, "printsetu.sqlite");
  mkdirSync(uploadsDir, { recursive: true });
  mkdirSync(backupDir, { recursive: true });
  mkdirSync(updatesDir, { recursive: true });
  const updateFeedUrl = options.updateFeedUrl || process.env.PRINTSETU_UPDATE_FEED_URL || DEFAULT_UPDATE_FEED_URL;
  const allowHttpUpdates = Boolean(options.allowHttpUpdates);
  let updateState = { state: "IDLE", percent: 0, downloaded: 0, total: 0, version: null, sha256: null, file_path: null, error: null, relaunch_required: false };

  const db = openDatabase(dbPath);
  const dryRun = options.dryRun ?? (process.env.PRINTSETU_DRY_RUN === "true" || process.platform !== "win32");
  const printDriver =
    options.printDriver ||
    (dryRun
      ? new MockPrintDriver()
      : new WindowsPrintDriver({
          sumatraPath: options.sumatraPath || process.env.PRINTSETU_SUMATRA_PATH || "SumatraPDF.exe",
        }));

  const cloudSync = new CloudSyncWorker({
    db,
    cloudApiUrl: options.cloudApiUrl || process.env.PRINTSETU_CLOUD_API_URL || "",
    deviceToken: options.deviceToken || process.env.PRINTSETU_CLOUD_DEVICE_TOKEN || "",
  });
  const cloudController = options.cloudController || null;
  const defaultCloudConfig = options.defaultCloudConfig || null;

  const maxUploadBytes = Number(options.maxUploadBytes || (Number(process.env.PRINTSETU_MAX_UPLOAD_MB) || 50) * 1024 * 1024);
  const sessionTtlHours = Number(options.sessionTtlHours || process.env.PRINTSETU_SESSION_TTL_HOURS || 24);
  const guestTokenTtlHours = Number(options.guestTokenTtlHours || process.env.PRINTSETU_GUEST_TOKEN_TTL_HOURS || 48);
  const paymentWebhookSecret = options.paymentWebhookSecret ?? process.env.PRINTSETU_PAYMENT_WEBHOOK_SECRET ?? "";
  const refundApprovalThresholdPaise = Number(options.refundApprovalThresholdPaise ?? 50000); // ₹500
  const maxFailedLogins = Number(options.maxFailedLogins ?? 5);
  const rateLimiter = createRateLimiter({
    maxRequests: Number(options.rateLimitMax || process.env.PRINTSETU_RATE_LIMIT_MAX || 300),
    windowMs: 60000,
  });

  // Safe crash recovery: never auto-reprint jobs stuck in PRINTING
  const reconciledOnBoot = reconcileInterruptedJobs(db);
  for (const row of reconciledOnBoot) {
    appendAuditLog(db, {
      action: "JOB_RECONCILE_REQUIRED_ON_BOOT",
      targetType: "print_job",
      targetId: row.id,
      reason: "Agent restarted while job was in PRINTING state.",
    });
  }

  function loadCustomRoleMap(businessId) {
    const map = new Map();
    if (!businessId) return map;
    const rows = db.prepare("SELECT role_code, permissions_json FROM custom_roles WHERE business_id = ?").all(businessId);
    for (const r of rows) map.set(r.role_code, JSON.parse(r.permissions_json));
    return map;
  }

  function getAuthContext(req) {
    const authHeader = String(req.headers.authorization || "");
    const bearer = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
    const deviceHeader = String(req.headers["x-device-token"] || "").trim();

    if (deviceHeader) {
      const hash = hashToken(deviceHeader);
      const dev = db
        .prepare("SELECT * FROM paired_devices WHERE token_hash = ? AND revoked_at IS NULL")
        .get(hash);
      if (dev) {
        db.prepare("UPDATE paired_devices SET last_seen_at = ? WHERE id = ?").run(new Date().toISOString(), dev.id);
        const scopes = JSON.parse(dev.scopes_json || "[]");
        return {
          type: "device",
          device: dev,
          user: { id: `device:${dev.id}`, business_id: dev.business_id, is_active: 1, full_name: dev.name },
          assignments: [{ role_code: "PAIRED_DEVICE", branch_id: dev.branch_id }],
          effectivePermissions: new Set(scopes),
        };
      }
      return null;
    }

    if (!bearer) return null;
    const tokenHash = hashToken(bearer);
    const session = db
      .prepare("SELECT * FROM sessions WHERE token_hash = ? AND revoked_at IS NULL")
      .get(tokenHash);
    if (!session) return null;
    if (Date.parse(session.expires_at) <= Date.now()) return null;

    const user = db.prepare("SELECT * FROM users WHERE id = ?").get(session.user_id);
    if (!user || !user.is_active) return null;

    const assignments = db.prepare("SELECT * FROM user_role_assignments WHERE user_id = ?").all(user.id);
    const overrides = db.prepare("SELECT * FROM user_permission_overrides WHERE user_id = ?").all(user.id);
    const customMap = loadCustomRoleMap(user.business_id);
    const effectivePermissions = resolveEffectivePermissions({
      assignments,
      customRolePermissions: customMap,
      overrides,
    });

    return { type: "user", session, user, assignments, overrides, effectivePermissions };
  }

  function requireAuth(req) {
    const ctx = getAuthContext(req);
    if (!ctx) throw new AppError("UNAUTHENTICATED", "Authentication required.", 401);
    return ctx;
  }

  function parsePrinterRow(row) {
    if (!row) return null;
    return {
      ...row,
      enabled: Boolean(row.enabled),
      supports_color: Boolean(row.supports_color),
      supports_duplex: Boolean(row.supports_duplex),
      supported_paper_sizes: JSON.parse(row.supported_paper_sizes_json || '["A4"]'),
      alerts: JSON.parse(row.alerts_json || "[]"),
    };
  }

  function parseOrderRow(row, { includeSensitive = true } = {}) {
    if (!row) return null;
    const out = {
      id: row.id,
      business_id: row.business_id,
      branch_id: row.branch_id,
      token_number: row.token_number,
      source_type: row.source_type,
      status: row.status,
      payment_status: row.payment_status,
      currency: row.currency,
      subtotal_paise: row.subtotal_paise,
      discount_paise: row.discount_paise,
      tax_paise: row.tax_paise,
      total_paise: row.total_paise,
      paid_paise: row.paid_paise,
      refunded_paise: row.refunded_paise,
      pricing_snapshot: JSON.parse(row.pricing_snapshot_json || "{}"),
      notes: row.notes,
      rating: row.rating,
      rating_comment: row.rating_comment,
      created_at: row.created_at,
      updated_at: row.updated_at,
    };
    if (includeSensitive) {
      out.customer_name = row.customer_name;
      out.customer_phone = row.customer_phone;
    }
    return out;
  }

  function getDefaultBranch(branchCodeOrId = null) {
    if (branchCodeOrId) {
      const byId = db.prepare("SELECT * FROM branches WHERE id = ? OR code = ? LIMIT 1").get(branchCodeOrId, branchCodeOrId);
      if (byId) return byId;
    }
    return db.prepare("SELECT * FROM branches ORDER BY created_at ASC LIMIT 1").get() || null;
  }

  async function discoverAndSyncPrinters(branch) {
    const discovered = (await printDriver.discoverPrinters()).filter((p) => p && !isVirtualPrinter(p));
    const now = new Date().toISOString();
    const existingRows = db.prepare("SELECT id, name, model FROM printers WHERE branch_id = ?").all(branch.id);
    for (const row of existingRows) {
      if (isVirtualPrinter({ name: row.name, model: row.model })) {
        db.prepare("DELETE FROM printers WHERE id = ?").run(row.id);
      }
    }
    const upsert = db.prepare(
      `INSERT INTO printers (id, business_id, branch_id, name, model, driver_type, supports_color, supports_duplex, supported_paper_sizes_json, priority, enabled, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(branch_id, name) DO UPDATE SET model = excluded.model, updated_at = excluded.updated_at`,
    );
    for (const p of discovered) {
      upsert.run(
        randomUUID(),
        branch.business_id,
        branch.id,
        p.name,
        p.model || p.name,
        dryRun ? "mock" : "windows",
        p.supports_color ? 1 : 0,
        p.supports_duplex ? 1 : 0,
        JSON.stringify(p.supported_paper_sizes || ["A4"]),
        Number(p.priority) || 100,
        p.enabled === false ? 0 : 1,
        now,
        now,
      );
    }
    await refreshPrinterTelemetry(branch.id);
    return db.prepare("SELECT * FROM printers WHERE branch_id = ? ORDER BY priority ASC, name ASC").all(branch.id).map(parsePrinterRow).filter((p) => !isVirtualPrinter(p));
  }

  async function refreshPrinterTelemetry(branchId) {
    const rows = db.prepare("SELECT * FROM printers WHERE branch_id = ?").all(branchId).filter((r) => !isVirtualPrinter({ name: r.name, model: r.model }));
    if (!rows.length) return [];
    const telemetry = await printDriver.readTelemetry(rows.map((r) => r.name));
    const now = new Date().toISOString();
    const stmt = db.prepare(
      `UPDATE printers SET state = ?, queue_length = ?, paper_level_percent = ?, toner_level_percent = ?, ink_level_percent = ?, supplies_status = ?, alerts_json = ?, status_detail = ?, checked_at = ?, updated_at = ?
       WHERE branch_id = ? AND name = ?`,
    );
    for (const t of telemetry) {
      stmt.run(
        t.state,
        t.queue_length,
        t.paper_level_percent,
        t.toner_level_percent,
        t.ink_level_percent,
        t.supplies_status,
        JSON.stringify(t.alerts || []),
        t.status_detail,
        now,
        now,
        branchId,
        t.printer_name,
      );
    }
    return db.prepare("SELECT * FROM printers WHERE branch_id = ? ORDER BY priority ASC, name ASC").all(branchId).map(parsePrinterRow).filter((p) => !isVirtualPrinter(p));
  }

  function recordOrderEvent(orderId, actorUserId, eventType, fromStatus, toStatus, detail = {}) {
    db.prepare(
      `INSERT INTO order_events (id, order_id, actor_user_id, event_type, from_status, to_status, detail_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(randomUUID(), orderId, actorUserId || null, eventType, fromStatus || null, toStatus || null, JSON.stringify(detail), new Date().toISOString());
  }

  function enqueueSync(entityType, entityId, operation, payload) {
    if (!cloudSync.isConfigured()) return;
    const now = new Date().toISOString();
    db.prepare(
      `INSERT OR IGNORE INTO sync_queue (id, entity_type, entity_id, operation, payload_json, idempotency_key, status, attempts, next_attempt_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'PENDING', 0, ?, ?, ?)`,
    ).run(randomUUID(), entityType, entityId, operation, JSON.stringify(payload), `${entityType}:${entityId}:${operation}:${Date.now()}`, now, now, now);
  }

  function nextTokenNumber(branchId) {
    db.prepare("UPDATE branches SET token_counter = token_counter + 1, updated_at = ? WHERE id = ?").run(new Date().toISOString(), branchId);
    const row = db.prepare("SELECT code, token_counter FROM branches WHERE id = ?").get(branchId);
    return `${row.code}-${String(row.token_counter).padStart(4, "0")}`;
  }

  function ensureInvoice(order, actorUserId = null) {
    const existing = db.prepare("SELECT * FROM invoices WHERE order_id = ?").get(order.id);
    if (existing) return { ...existing, snapshot: JSON.parse(existing.snapshot_json) };
    const countRow = db.prepare("SELECT COUNT(*) as c FROM invoices WHERE business_id = ?").get(order.business_id);
    const invoiceNumber = `INV-${new Date().getFullYear()}-${String((countRow?.c || 0) + 1).padStart(5, "0")}`;
    const business = db.prepare("SELECT id, name, legal_name, address, contact_phone, tax_id, currency FROM businesses WHERE id = ?").get(order.business_id);
    const branch = db.prepare("SELECT id, name, code, address FROM branches WHERE id = ?").get(order.branch_id);
    const payments = db.prepare("SELECT method, amount_paise, status, provider_ref, created_at FROM payments WHERE order_id = ?").all(order.id);
    const snapshot = {
      invoice_number: invoiceNumber,
      issued_at: new Date().toISOString(),
      business,
      branch,
      order: parseOrderRow(order, { includeSensitive: true }),
      payments,
    };
    const id = randomUUID();
    db.prepare(
      `INSERT INTO invoices (id, business_id, branch_id, order_id, invoice_number, snapshot_json, issued_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(id, order.business_id, order.branch_id, order.id, invoiceNumber, JSON.stringify(snapshot), snapshot.issued_at);
    appendAuditLog(db, {
      businessId: order.business_id,
      branchId: order.branch_id,
      actorUserId,
      action: "INVOICE_ISSUED",
      targetType: "invoice",
      targetId: id,
      newValue: { invoice_number: invoiceNumber, total_paise: order.total_paise },
    });
    return { id, invoice_number: invoiceNumber, snapshot, issued_at: snapshot.issued_at };
  }

  async function processNextQueuedJob(branchId, actorUserId = null) {
    const branch = db.prepare("SELECT * FROM branches WHERE id = ?").get(branchId);
    if (!branch) throw new AppError("NOT_FOUND", "Branch not found.", 404);
    if (branch.queue_paused) return { processed: false, reason: "Queue is paused." };

    const job = db
      .prepare("SELECT * FROM print_jobs WHERE branch_id = ? AND status = 'QUEUED' ORDER BY created_at ASC LIMIT 1")
      .get(branchId);
    if (!job) return { processed: false, reason: "No queued jobs." };

    await refreshPrinterTelemetry(branchId);
    const printers = db.prepare("SELECT * FROM printers WHERE branch_id = ?").all(branchId).map(parsePrinterRow);
    const telemetryRows = printers.map((p) => ({
      printer_name: p.name,
      state: p.state,
      queue_length: p.queue_length,
    }));

    const selection = choosePrinterForJob({
      printers,
      telemetryRows,
      healthAvailable: printers.some((p) => Boolean(p.checked_at)),
      job: {
        is_color: Boolean(job.is_color),
        is_duplex: Boolean(job.is_duplex),
        paper_size: job.paper_size,
      },
      preferredPrinterName: job.requested_printer || null,
      autoBalance: Boolean(branch.auto_balance),
      allowOverrideIncompatible: Boolean(job.override_incompatible),
    });

    if (!selection.printer) {
      return { processed: false, job_id: job.id, reason: selection.reason };
    }

    const fileRow = job.file_id ? db.prepare("SELECT * FROM uploaded_files WHERE id = ?").get(job.file_id) : null;
    const filePath = fileRow ? join(uploadsDir, fileRow.storage_key) : join(uploadsDir, "photocopy-placeholder.txt");
    if (!fileRow && !existsSync(filePath)) writeFileSync(filePath, "PrintSetu photocopy job\n");

    const now = new Date().toISOString();
    db.prepare(
      "UPDATE print_jobs SET status = 'PRINTING', assigned_printer = ?, attempts = attempts + 1, started_at = ?, updated_at = ? WHERE id = ?",
    ).run(selection.printer.name, now, now, job.id);
    db.prepare("UPDATE orders SET status = 'PRINTING', updated_at = ? WHERE id = ?").run(now, job.order_id);
    recordOrderEvent(job.order_id, actorUserId, "PRINT_STARTED", "QUEUED", "PRINTING", { printer: selection.printer.name });

    try {
      const result = await printDriver.printJob(
        {
          id: job.id,
          copies: job.copies,
          is_color: Boolean(job.is_color),
          is_duplex: Boolean(job.is_duplex),
          paper_size: job.paper_size,
          orientation: job.orientation,
          page_range: job.page_range,
          page_scaling: job.page_scaling,
          custom_scale_percent: job.custom_scale_percent,
          collate: Boolean(job.collate_copies),
        },
        filePath,
        selection.printer.name,
      );
      const doneAt = new Date().toISOString();
      db.prepare("UPDATE print_jobs SET status = 'COMPLETED', completed_at = ?, last_error = NULL, updated_at = ? WHERE id = ?").run(doneAt, doneAt, job.id);
      db.prepare("UPDATE orders SET status = 'COMPLETED', updated_at = ? WHERE id = ?").run(doneAt, job.order_id);
      recordOrderEvent(job.order_id, actorUserId, "PRINT_COMPLETED", "PRINTING", "COMPLETED", { printer: selection.printer.name, driver: result.driver });
      appendAuditLog(db, {
        businessId: job.business_id,
        branchId: job.branch_id,
        actorUserId,
        action: "JOB_PRINTED",
        targetType: "print_job",
        targetId: job.id,
        newValue: { printer: selection.printer.name, driver: result.driver },
      });
      enqueueSync("print_job", job.id, "COMPLETED", { order_id: job.order_id, printer: selection.printer.name });
      return { processed: true, ok: true, job_id: job.id, order_id: job.order_id, printer: selection.printer.name, args: result.args };
    } catch (err) {
      const failAt = new Date().toISOString();
      const msg = String(err.message || err).slice(0, 300);
      db.prepare("UPDATE print_jobs SET status = 'FAILED', last_error = ?, updated_at = ? WHERE id = ?").run(msg, failAt, job.id);
      db.prepare("UPDATE orders SET status = 'FAILED', updated_at = ? WHERE id = ?").run(failAt, job.order_id);
      recordOrderEvent(job.order_id, actorUserId, "PRINT_FAILED", "PRINTING", "FAILED", { printer: selection.printer.name, error: msg });
      appendAuditLog(db, {
        businessId: job.business_id,
        branchId: job.branch_id,
        actorUserId,
        action: "JOB_FAILED",
        targetType: "print_job",
        targetId: job.id,
        newValue: { printer: selection.printer.name, error: msg },
      });
      return { processed: true, ok: false, job_id: job.id, order_id: job.order_id, error: msg };
    }
  }

  async function createOrderInternal({ body, authCtx = null, isGuest = false }) {
    const branch = getDefaultBranch(body.branch_id || body.branch_code);
    if (!branch) throw new AppError("SHOP_NOT_CONFIGURED", "Shop is not set up yet. Complete initial setup first.", 503);
    if (isGuest && !branch.is_open) {
      throw new AppError("BRANCH_CLOSED", "This counter is currently closed for new uploads.", 403);
    }

    const idempotencyKey = body.idempotency_key ? String(body.idempotency_key).trim().slice(0, 100) : null;
    if (idempotencyKey) {
      const existing = db
        .prepare("SELECT * FROM orders WHERE branch_id = ? AND idempotency_key = ?")
        .get(branch.id, idempotencyKey);
      if (existing) {
        return {
          duplicate: true,
          order: parseOrderRow(existing, { includeSensitive: !isGuest }),
        };
      }
    }

    const sourceType = String(body.source_type || (isGuest ? "CUSTOMER_UPLOAD" : "COUNTER_ORDER")).toUpperCase();
    const allowedSources = ["CUSTOMER_UPLOAD", "COUNTER_ORDER", "COUNTER_PHOTOCOPY", "PASSPORT_PHOTO", "ID_CARD", "PDF_UTILITY"];
    if (!allowedSources.includes(sourceType)) {
      throw new AppError("INVALID_SOURCE_TYPE", "Unsupported order source type.", 400);
    }

    let fileMeta = null;
    let fileBytes = null;
    let serverPageCount = 1;

    if (body.file_base64) {
      fileBytes = Buffer.from(String(body.file_base64), "base64");
      fileMeta = validateUploadFile({
        fileName: body.file_name || "document.pdf",
        mimeType: body.mime_type || "application/pdf",
        bytes: fileBytes,
        maxBytes: maxUploadBytes,
      });
      const counted = await countDocumentPages(fileMeta.mimeType, fileBytes);
      if (counted !== null) serverPageCount = counted;
      else serverPageCount = Math.max(1, Math.min(500, Number(body.estimated_pages) || 1));
    } else if (sourceType === "COUNTER_PHOTOCOPY" || sourceType === "ID_CARD" || sourceType === "PASSPORT_PHOTO") {
      serverPageCount = Math.max(1, Math.min(500, Number(body.page_count) || 1));
    } else {
      throw new AppError("FILE_REQUIRED", "A valid document upload is required.", 400);
    }

    const copies = Math.max(1, Math.min(500, Number(body.copies) || 1));
    const isColor = Boolean(body.is_color);
    const isDuplex = Boolean(body.is_duplex);
    const paperSize = String(body.paper_size || "A4").toUpperCase();
    const orientation = body.orientation === "landscape" ? "landscape" : "portrait";
    const pageRange = String(body.page_range || "all").trim();
    const pageScaling = ["actual", "fit", "shrink", "custom"].includes(body.page_scaling) ? body.page_scaling : "fit";
    const customScalePercent = pageScaling === "custom" ? Math.max(10, Math.min(400, Number(body.custom_scale_percent) || 100)) : null;
    const collate = body.collate === false ? 0 : 1;

    // Validate extra services strictly from DB (ignore any client-supplied price!)
    const requestedKeys = Array.isArray(body.service_keys) ? body.service_keys.map(String) : [];
    const extraServices = [];
    if (requestedKeys.length) {
      const configured = db
        .prepare("SELECT * FROM extra_services WHERE branch_id = ? AND enabled = 1")
        .all(branch.id);
      const byKey = new Map(configured.map((s) => [s.service_key, s]));
      for (const k of new Set(requestedKeys)) {
        const svc = byKey.get(k);
        if (!svc) throw new AppError("INVALID_SERVICE", `Extra service "${k}" is unavailable.`, 400);
        extraServices.push(svc);
      }
    }

    const manualDiscountPaise = !isGuest && body.manual_discount_paise ? Math.max(0, Math.floor(Number(body.manual_discount_paise))) : 0;
    const canOverrideDiscount = Boolean(authCtx && authCtx.effectivePermissions?.has(P.DISCOUNTS_OVERRIDE));
    const pricingConfig = JSON.parse(branch.pricing_config_json || getDefaultBranchPricingJson());

    // Trusted server-side pricing calculation — ignores any client-supplied total!
    const snapshot = calculateOrderPrice({
      sourceType,
      paperSize,
      isColor,
      isDuplex,
      copies,
      documentPageCount: serverPageCount,
      pageRange,
      extraServices,
      pricingConfig,
      manualDiscountPaise,
      canOverrideDiscountLimit: canOverrideDiscount,
      freePrintReward: false,
    });

    const requestedPrinter = body.requested_printer ? String(body.requested_printer).trim() : null;
    const overrideIncompatible = Boolean(!isGuest && body.override_incompatible && authCtx?.effectivePermissions?.has(P.PRINTERS_MANAGE));
    if (requestedPrinter && !overrideIncompatible) {
      const pRow = db.prepare("SELECT * FROM printers WHERE branch_id = ? AND name = ?").get(branch.id, requestedPrinter);
      if (!pRow) throw new AppError("PRINTER_NOT_FOUND", `Printer "${requestedPrinter}" not found.`, 404);
      const compat = isPrinterCompatible(parsePrinterRow(pRow), { is_color: isColor, is_duplex: isDuplex, paper_size: paperSize });
      if (!compat.compatible) throw new AppError("INCOMPATIBLE_PRINTER", compat.reason, 400);
    }

    const orderId = randomUUID();
    const jobId = randomUUID();
    const fileId = fileMeta ? randomUUID() : null;
    const tracking = generateOpaqueToken("trk_");
    const now = new Date().toISOString();
    const expiresAt = new Date(Date.now() + guestTokenTtlHours * 3600 * 1000).toISOString();
    const tokenNumber = nextTokenNumber(branch.id);
    const initialStatus = isGuest && !branch.auto_print ? "AWAITING_PAYMENT" : branch.auto_print ? "QUEUED" : "UPLOADED";

    if (fileMeta && fileBytes) {
      const storageKey = `${orderId}-${fileId}${fileMeta.ext}`;
      writeFileSync(join(uploadsDir, storageKey), fileBytes);
      fileMeta.storageKey = storageKey;
      fileMeta.sha256 = createHash("sha256").update(fileBytes).digest("hex");
    }

    withTransaction(db, () => {
      db.prepare(
        `INSERT INTO orders (
           id, business_id, branch_id, created_by_user_id, token_number,
           tracking_token_hash, tracking_expires_at, idempotency_key, source_type,
           customer_name, customer_phone, status, payment_status, currency,
           subtotal_paise, discount_paise, tax_paise, total_paise, pricing_snapshot_json,
           notes, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'UNPAID', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        orderId,
        branch.business_id,
        branch.id,
        authCtx?.type === "user" ? authCtx.user.id : null,
        tokenNumber,
        tracking.hash,
        expiresAt,
        idempotencyKey,
        sourceType,
        body.customer_name ? String(body.customer_name).slice(0, 80) : null,
        body.customer_phone ? normalizeIndianPhone(body.customer_phone) || String(body.customer_phone).slice(0, 20) : null,
        initialStatus,
        snapshot.currency,
        snapshot.subtotal_paise,
        snapshot.discount_paise,
        snapshot.tax_paise,
        snapshot.total_paise,
        JSON.stringify(snapshot),
        body.notes ? String(body.notes).slice(0, 300) : null,
        now,
        now,
      );

      if (fileMeta) {
        db.prepare(
          `INSERT INTO uploaded_files (id, order_id, storage_key, original_name, mime_type, byte_size, sha256_hash, page_count, expires_at, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(fileId, orderId, fileMeta.storageKey, fileMeta.safeName, fileMeta.mimeType, fileMeta.size, fileMeta.sha256, serverPageCount, expiresAt, now);
      }

      db.prepare(
        `INSERT INTO print_jobs (
           id, business_id, branch_id, order_id, file_id, status,
           is_color, is_duplex, copies, paper_size, orientation, page_range,
           page_scaling, custom_scale_percent, collate_copies, requested_printer, override_incompatible,
           created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        jobId,
        branch.business_id,
        branch.id,
        orderId,
        fileId,
        initialStatus,
        isColor ? 1 : 0,
        isDuplex ? 1 : 0,
        copies,
        paperSize,
        orientation,
        pageRange,
        pageScaling,
        customScalePercent,
        collate,
        requestedPrinter,
        overrideIncompatible ? 1 : 0,
        now,
        now,
      );

      recordOrderEvent(orderId, authCtx?.type === "user" ? authCtx.user.id : null, "ORDER_CREATED", null, initialStatus, {
        source_type: sourceType,
        total_paise: snapshot.total_paise,
      });

      appendAuditLog(db, {
        businessId: branch.business_id,
        branchId: branch.id,
        actorUserId: authCtx?.type === "user" ? authCtx.user.id : null,
        action: "ORDER_CREATED",
        targetType: "order",
        targetId: orderId,
        newValue: { token_number: tokenNumber, source_type: sourceType, total_paise: snapshot.total_paise },
      });

      enqueueSync("order", orderId, "CREATE", { token_number: tokenNumber, status: initialStatus, total_paise: snapshot.total_paise });
    });

    const created = db.prepare("SELECT * FROM orders WHERE id = ?").get(orderId);
    return {
      duplicate: false,
      tracking_token: tracking.token,
      tracking_expires_at: expiresAt,
      order: parseOrderRow(created, { includeSensitive: !isGuest }),
      job_id: jobId,
    };
  }

  async function handleApi(req, res, url) {
    const method = req.method || "GET";
    const path = url.pathname;
    const clientIp = req.socket?.remoteAddress || "local";

    if (!rateLimiter(`${clientIp}:${path.startsWith("/api/auth") ? "auth" : "gen"}`)) {
      throw new AppError("RATE_LIMITED", "Too many requests. Please slow down.", 429);
    }

    // ── Health & Connectivity ──
    if (method === "GET" && path === "/api/health") {
      const bizCount = db.prepare("SELECT COUNT(*) as c FROM businesses").get().c;
      const cs = cloudController?.getStatus?.() || null;
      const cloudActive = Boolean(cs?.configured || cloudSync.isConfigured());
      return sendJson(res, 200, {
        ok: true,
        product: "PrintSetu",
        version: AGENT_VERSION,
        mode: cs?.configured ? "cloud" : cloudSync.isConfigured() ? "hybrid" : "local",
        dry_run: dryRun,
        setup_required: bizCount === 0,
        cloud_configured: cloudActive,
        cloud_status: cs ? {
          configured: Boolean(cs.configured),
          connected: Boolean(cs.connected),
          shop_name: cs.shop_name || null,
          short_code: cs.short_code || null,
          last_poll_at: cs.last_poll_at || null,
          last_error: cs.last_error || null,
          has_default_cloud: Boolean(cs.has_default_cloud),
        } : null,
        reconciled_on_boot: reconciledOnBoot.length,
        timestamp: new Date().toISOString(),
      });
    }

    // ── First-run setup (single-owner small-shop mode) ──
    if (method === "POST" && path === "/api/setup") {
      const bizCount = db.prepare("SELECT COUNT(*) as c FROM businesses").get().c;
      if (bizCount > 0) throw new AppError("ALREADY_SETUP", "PrintSetu is already initialised.", 409);
      const body = await readJsonBody(req);
      const shopName = String(body.business_name || "").trim();
      const ownerEmail = String(body.owner_email || "").trim().toLowerCase();
      const ownerName = String(body.owner_name || "Shop Owner").trim();
      const ownerPassword = String(body.owner_password || "");
      if (!shopName || !ownerEmail || ownerPassword.length < 8) {
        throw new AppError("INVALID_INPUT", "Provide business_name, owner_email, and owner_password (min 8 chars).", 400);
      }

      const now = new Date().toISOString();
      const businessId = randomUUID();
      const branchId = randomUUID();
      const userId = randomUUID();
      const slug = shopName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "printsetu-shop";
      const branchCode = String(body.branch_code || "MAIN").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 10) || "MAIN";
      const pwHash = hashPassword(ownerPassword);
      const sessionTok = generateOpaqueToken("ses_");

      withTransaction(db, () => {
        db.prepare(
          `INSERT INTO businesses (id, name, slug, address, contact_phone, contact_email, currency, single_shop_mode, loyalty_enabled, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
        ).run(businessId, shopName, slug, body.address || null, body.contact_phone || null, ownerEmail, body.currency || "INR", body.loyalty_enabled ? 1 : 0, now, now);

        db.prepare(
          `INSERT INTO branches (id, business_id, name, code, address, contact_phone, is_open, auto_print, auto_balance, pricing_config_json, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 1, 0, 1, ?, ?, ?)`,
        ).run(branchId, businessId, body.branch_name || "Main Counter", branchCode, body.address || null, body.contact_phone || null, getDefaultBranchPricingJson(), now, now);

        seedDefaultExtraServices(db, businessId, branchId);

        db.prepare(
          `INSERT INTO users (id, business_id, email, full_name, phone, password_hash, is_active, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`,
        ).run(userId, businessId, ownerEmail, ownerName, body.contact_phone || null, pwHash, now, now);

        db.prepare(
          `INSERT INTO user_role_assignments (id, user_id, business_id, branch_id, role_code, granted_by, created_at)
           VALUES (?, ?, ?, NULL, ?, ?, ?)`,
        ).run(randomUUID(), userId, businessId, ROLES.BUSINESS_OWNER, userId, now);

        db.prepare(
          `INSERT INTO sessions (id, user_id, token_hash, device_label, ip_address, expires_at, created_at)
           VALUES (?, ?, ?, 'Setup Browser', ?, ?, ?)`,
        ).run(randomUUID(), userId, sessionTok.hash, clientIp, new Date(Date.now() + sessionTtlHours * 3600 * 1000).toISOString(), now);

        appendAuditLog(db, {
          businessId,
          branchId,
          actorUserId: userId,
          action: "SHOP_INITIALIZED",
          targetType: "business",
          targetId: businessId,
          newValue: { name: shopName, branch_code: branchCode },
        });
      });

      const branch = db.prepare("SELECT * FROM branches WHERE id = ?").get(branchId);
      await discoverAndSyncPrinters(branch);
      return sendJson(res, 201, {
        token: sessionTok.token,
        business_id: businessId,
        branch_id: branchId,
        user: { id: userId, email: ownerEmail, full_name: ownerName, roles: [ROLES.BUSINESS_OWNER] },
      });
    }

    // ── Auth ──
    if (method === "POST" && path === "/api/auth/login") {
      const body = await readJsonBody(req);
      const email = String(body.email || "").trim().toLowerCase();
      const password = String(body.password || "");
      const user = db.prepare("SELECT * FROM users WHERE email = ?").get(email);
      const now = new Date();
      const nowIso = now.toISOString();

      if (!user) {
        db.prepare("INSERT INTO login_history (id, email, success, reason, ip_address, user_agent, created_at) VALUES (?, ?, 0, 'USER_NOT_FOUND', ?, ?, ?)")
          .run(randomUUID(), email, clientIp, String(req.headers["user-agent"] || "").slice(0, 120), nowIso);
        throw new AppError("INVALID_CREDENTIALS", "Invalid email or password.", 401);
      }
      if (!user.is_active) {
        db.prepare("INSERT INTO login_history (id, user_id, email, success, reason, ip_address, user_agent, created_at) VALUES (?, ?, ?, 0, 'DEACTIVATED', ?, ?, ?)")
          .run(randomUUID(), user.id, email, clientIp, String(req.headers["user-agent"] || "").slice(0, 120), nowIso);
        throw new AppError("ACCOUNT_DEACTIVATED", "This account has been deactivated.", 403);
      }
      if (user.locked_until && Date.parse(user.locked_until) > now.getTime()) {
        throw new AppError("ACCOUNT_LOCKED", "Too many failed attempts. Please try again later.", 423);
      }
      if (!verifyPassword(password, user.password_hash)) {
        const failed = Number(user.failed_login_count || 0) + 1;
        const lockedUntil = failed >= maxFailedLogins ? new Date(now.getTime() + 15 * 60 * 1000).toISOString() : null;
        db.prepare("UPDATE users SET failed_login_count = ?, locked_until = ?, updated_at = ? WHERE id = ?").run(failed, lockedUntil, nowIso, user.id);
        db.prepare("INSERT INTO login_history (id, user_id, email, success, reason, ip_address, user_agent, created_at) VALUES (?, ?, ?, 0, 'BAD_PASSWORD', ?, ?, ?)")
          .run(randomUUID(), user.id, email, clientIp, String(req.headers["user-agent"] || "").slice(0, 120), nowIso);
        throw new AppError("INVALID_CREDENTIALS", "Invalid email or password.", 401);
      }

      const sessionTok = generateOpaqueToken("ses_");
      db.prepare("UPDATE users SET failed_login_count = 0, locked_until = NULL, last_login_at = ?, updated_at = ? WHERE id = ?").run(nowIso, nowIso, user.id);
      db.prepare(
        `INSERT INTO sessions (id, user_id, token_hash, device_label, ip_address, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run(randomUUID(), user.id, sessionTok.hash, String(body.device_label || "Web").slice(0, 80), clientIp, new Date(now.getTime() + sessionTtlHours * 3600 * 1000).toISOString(), nowIso);
      db.prepare("INSERT INTO login_history (id, user_id, email, success, reason, ip_address, user_agent, created_at) VALUES (?, ?, ?, 1, 'OK', ?, ?, ?)")
        .run(randomUUID(), user.id, email, clientIp, String(req.headers["user-agent"] || "").slice(0, 120), nowIso);

      const assignments = db.prepare("SELECT role_code, branch_id, expires_at FROM user_role_assignments WHERE user_id = ?").all(user.id);
      const overrides = db.prepare("SELECT * FROM user_permission_overrides WHERE user_id = ?").all(user.id);
      const effective = [...resolveEffectivePermissions({ assignments, customRolePermissions: loadCustomRoleMap(user.business_id), overrides })];

      return sendJson(res, 200, {
        token: sessionTok.token,
        user: {
          id: user.id,
          business_id: user.business_id,
          email: user.email,
          full_name: user.full_name,
          assignments,
          permissions: effective,
        },
      });
    }

    if (method === "POST" && path === "/api/auth/logout") {
      const ctx = requireAuth(req);
      if (ctx.session) {
        db.prepare("UPDATE sessions SET revoked_at = ? WHERE id = ?").run(new Date().toISOString(), ctx.session.id);
      }
      return sendJson(res, 200, { ok: true });
    }

    if (method === "GET" && path === "/api/auth/me") {
      const ctx = requireAuth(req);
      const biz = ctx.user.business_id
        ? db.prepare("SELECT id, name, slug, currency, single_shop_mode, loyalty_enabled, address, contact_phone, logo_url FROM businesses WHERE id = ?").get(ctx.user.business_id)
        : null;
      return sendJson(res, 200, {
        user: {
          id: ctx.user.id,
          business_id: ctx.user.business_id,
          email: ctx.user.email,
          full_name: ctx.user.full_name,
          assignments: ctx.assignments,
          permissions: [...ctx.effectivePermissions],
        },
        business: biz,
      });
    }

    // ── Public Customer Endpoints ──
    if (method === "GET" && path === "/api/public/branch") {
      const branch = getDefaultBranch(url.searchParams.get("b"));
      if (!branch) throw new AppError("SHOP_NOT_CONFIGURED", "Shop not configured yet.", 503);
      const biz = db.prepare("SELECT id, name, address, contact_phone, currency, logo_url, loyalty_enabled FROM businesses WHERE id = ?").get(branch.business_id);
      const services = db
        .prepare("SELECT service_key, label, price_paise, price_unit FROM extra_services WHERE branch_id = ? AND enabled = 1 ORDER BY sort_order ASC")
        .all(branch.id);
      const pricing = JSON.parse(branch.pricing_config_json || getDefaultBranchPricingJson());
      return sendJson(res, 200, {
        business: { ...biz, loyalty_enabled: Boolean(biz.loyalty_enabled) },
        branch: { id: branch.id, name: branch.name, code: branch.code, is_open: Boolean(branch.is_open), address: branch.address },
        extra_services: services,
        pricing: { currency: pricing.currency, rates_paise: pricing.rates_paise, minimum_order_paise: pricing.minimum_order_paise, tax_rate_bps: pricing.tax_rate_bps, bulk_discount: pricing.bulk_discount },
        passport_presets: PASSPORT_PHOTO_PRESETS,
        signature_notice: SIGNATURE_CAPABILITY_NOTICE,
      });
    }

    if (method === "POST" && path === "/api/public/estimate") {
      const body = await readJsonBody(req);
      const branch = getDefaultBranch(body.branch_id || body.branch_code);
      if (!branch) throw new AppError("SHOP_NOT_CONFIGURED", "Shop not configured yet.", 503);
      const configured = db.prepare("SELECT * FROM extra_services WHERE branch_id = ? AND enabled = 1").all(branch.id);
      const byKey = new Map(configured.map((s) => [s.service_key, s]));
      const extraServices = (Array.isArray(body.service_keys) ? body.service_keys : []).map((k) => byKey.get(String(k))).filter(Boolean);
      const estimate = calculateOrderPrice({
        sourceType: body.source_type || "CUSTOMER_UPLOAD",
        paperSize: body.paper_size || "A4",
        isColor: Boolean(body.is_color),
        isDuplex: Boolean(body.is_duplex),
        copies: Math.max(1, Number(body.copies) || 1),
        documentPageCount: Math.max(1, Number(body.page_count) || 1),
        pageRange: body.page_range || "all",
        extraServices,
        pricingConfig: JSON.parse(branch.pricing_config_json || getDefaultBranchPricingJson()),
      });
      return sendJson(res, 200, { estimate, disclaimer: "Final amount is recalculated on server from the uploaded file." });
    }

    if (method === "POST" && path === "/api/orders") {
      const authCtx = getAuthContext(req);
      const body = await readJsonBody(req);
      const isGuest = !authCtx || !authCtx.effectivePermissions.has(P.ORDERS_CREATE) || authCtx.assignments.some((a) => a.role_code === ROLES.CUSTOMER);
      if (!isGuest) assertPermission(authCtx, P.ORDERS_CREATE, { businessId: authCtx.user.business_id });
      const result = await createOrderInternal({ body, authCtx, isGuest });
      return sendJson(res, result.duplicate ? 200 : 201, result);
    }

    const trackMatch = path.match(/^\/api\/track\/([A-Za-z0-9_\-]+)$/);
    if (method === "GET" && trackMatch) {
      const hash = hashToken(trackMatch[1]);
      const order = db.prepare("SELECT * FROM orders WHERE tracking_token_hash = ?").get(hash);
      if (!order) throw new AppError("ORDER_NOT_FOUND", "Order not found or tracking token invalid.", 404);
      if (order.tracking_expires_at && Date.parse(order.tracking_expires_at) <= Date.now()) {
        throw new AppError("TRACKING_EXPIRED", "This tracking link has expired.", 410);
      }
      const events = db
        .prepare("SELECT event_type, to_status, created_at FROM order_events WHERE order_id = ? ORDER BY created_at ASC")
        .all(order.id);
      return sendJson(res, 200, { order: parseOrderRow(order, { includeSensitive: false }), events });
    }

    // ── Orders, Photocopy & Files (authenticated) ──
    if (method === "POST" && path === "/api/photocopy") {
      const ctx = requireAuth(req);
      assertPermission(ctx, P.ORDERS_CREATE, { businessId: ctx.user.business_id });
      const body = await readJsonBody(req);
      const result = await createOrderInternal({
        body: { ...body, source_type: "COUNTER_PHOTOCOPY" },
        authCtx: ctx,
        isGuest: false,
      });
      return sendJson(res, result.duplicate ? 200 : 201, result);
    }

    if (method === "GET" && path === "/api/orders") {
      const ctx = requireAuth(req);
      assertPermission(ctx, P.ORDERS_VIEW, { businessId: ctx.user.business_id });
      const branchId = url.searchParams.get("branch_id");
      const statusFilter = url.searchParams.get("status");
      const clauses = ["business_id = ?"];
      const params = [ctx.user.business_id];
      const hasGlobal = ctx.assignments.some((a) => !a.branch_id && (!a.expires_at || Date.parse(a.expires_at) > Date.now()));
      if (branchId) {
        assertPermission(ctx, P.ORDERS_VIEW, { businessId: ctx.user.business_id, branchId });
        clauses.push("branch_id = ?");
        params.push(branchId);
      } else if (!hasGlobal) {
        const branchIds = ctx.assignments.map((a) => a.branch_id).filter(Boolean);
        if (!branchIds.length) return sendJson(res, 200, { orders: [] });
        clauses.push(`branch_id IN (${branchIds.map(() => "?").join(",")})`);
        params.push(...branchIds);
      }
      if (statusFilter) {
        clauses.push("status = ?");
        params.push(statusFilter);
      }
      const rows = db.prepare(`SELECT * FROM orders WHERE ${clauses.join(" AND ")} ORDER BY created_at DESC LIMIT 200`).all(...params);
      return sendJson(res, 200, { orders: rows.map((r) => parseOrderRow(r, { includeSensitive: true })) });
    }

    const orderMatch = path.match(/^\/api\/orders\/([A-Za-z0-9\-]+)$/);
    if (method === "GET" && orderMatch) {
      const ctx = requireAuth(req);
      const order = db.prepare("SELECT * FROM orders WHERE id = ?").get(orderMatch[1]);
      if (!order) throw new AppError("ORDER_NOT_FOUND", "Order not found.", 404);
      const isOwnerCustomer = order.created_by_user_id && order.created_by_user_id === ctx.user.id;
      if (!isOwnerCustomer) {
        assertPermission(ctx, P.ORDERS_VIEW, { businessId: order.business_id, branchId: order.branch_id });
      }
      const jobs = db.prepare("SELECT * FROM print_jobs WHERE order_id = ?").all(order.id);
      const payments = db.prepare("SELECT * FROM payments WHERE order_id = ? ORDER BY created_at ASC").all(order.id);
      const events = db.prepare("SELECT * FROM order_events WHERE order_id = ? ORDER BY created_at ASC").all(order.id);
      return sendJson(res, 200, { order: parseOrderRow(order), jobs, payments, events });
    }

    const orderFileMatch = path.match(/^\/api\/orders\/([A-Za-z0-9\-]+)\/file$/);
    if (method === "GET" && orderFileMatch) {
      const ctx = requireAuth(req);
      const order = db.prepare("SELECT * FROM orders WHERE id = ?").get(orderFileMatch[1]);
      if (!order) throw new AppError("ORDER_NOT_FOUND", "Order not found.", 404);
      // Platform support explicitly denied customer file access by default
      assertPermission(ctx, P.FILES_VIEW, { businessId: order.business_id, branchId: order.branch_id });
      const file = db.prepare("SELECT * FROM uploaded_files WHERE order_id = ? AND deleted_at IS NULL LIMIT 1").get(order.id);
      if (!file) throw new AppError("FILE_NOT_FOUND", "No file attached to this order.", 404);
      const fullPath = join(uploadsDir, file.storage_key);
      if (!existsSync(fullPath)) throw new AppError("FILE_EXPIRED", "File is no longer stored on disk.", 410);
      const data = readFileSync(fullPath);
      setSecurityHeaders(res);
      res.writeHead(200, {
        "content-type": file.mime_type,
        "content-disposition": `attachment; filename="${file.original_name.replace(/"/g, "")}"`,
        "content-length": data.length,
      });
      return res.end(data);
    }

    const orderStatusMatch = path.match(/^\/api\/orders\/([A-Za-z0-9\-]+)\/status$/);
    if (method === "POST" && orderStatusMatch) {
      const ctx = requireAuth(req);
      const order = db.prepare("SELECT * FROM orders WHERE id = ?").get(orderStatusMatch[1]);
      if (!order) throw new AppError("ORDER_NOT_FOUND", "Order not found.", 404);
      const body = await readJsonBody(req);
      const toStatus = String(body.status || "").toUpperCase();
      if (toStatus === "CANCELLED") assertPermission(ctx, P.ORDERS_CANCEL, { businessId: order.business_id, branchId: order.branch_id });
      else assertPermission(ctx, P.ORDERS_APPROVE, { businessId: order.business_id, branchId: order.branch_id });
      if (!canTransitionOrderState(order.status, toStatus)) {
        throw new AppError("INVALID_TRANSITION", `Cannot transition order from ${order.status} to ${toStatus}.`, 400);
      }
      const now = new Date().toISOString();
      db.prepare("UPDATE orders SET status = ?, updated_at = ? WHERE id = ?").run(toStatus, now, order.id);
      if (["QUEUED", "CANCELLED"].includes(toStatus)) {
        db.prepare("UPDATE print_jobs SET status = ?, updated_at = ? WHERE order_id = ?").run(toStatus, now, order.id);
      }
      recordOrderEvent(order.id, ctx.user.id, "STATUS_CHANGED", order.status, toStatus, { note: body.note || null });
      return sendJson(res, 200, { order: parseOrderRow(db.prepare("SELECT * FROM orders WHERE id = ?").get(order.id)) });
    }

    const orderRateMatch = path.match(/^\/api\/orders\/([A-Za-z0-9\-]+)\/rate$/);
    if (method === "POST" && orderRateMatch) {
      const body = await readJsonBody(req);
      const tokHash = hashToken(body.tracking_token || "");
      const order = db.prepare("SELECT * FROM orders WHERE id = ? AND tracking_token_hash = ?").get(orderRateMatch[1], tokHash);
      if (!order) throw new AppError("FORBIDDEN", "Valid tracking token required to rate order.", 403);
      const rating = Math.floor(Number(body.rating));
      if (!Number.isInteger(rating) || rating < 1 || rating > 5) throw new AppError("INVALID_RATING", "Rating must be 1–5.", 400);
      db.prepare("UPDATE orders SET rating = ?, rating_comment = ?, updated_at = ? WHERE id = ?")
        .run(rating, body.comment ? String(body.comment).slice(0, 300) : null, new Date().toISOString(), order.id);
      return sendJson(res, 200, { ok: true });
    }

    // ── Queue & Job Operations ──
    if (method === "GET" && path === "/api/queue") {
      const ctx = requireAuth(req);
      assertPermission(ctx, P.ORDERS_VIEW, { businessId: ctx.user.business_id });
      const branch = getDefaultBranch(url.searchParams.get("branch_id"));
      if (!branch) throw new AppError("NOT_FOUND", "Branch not found.", 404);
      const jobs = db
        .prepare(
          `SELECT j.*, o.token_number, o.customer_name, o.total_paise, o.payment_status, f.original_name, f.page_count
           FROM print_jobs j
           JOIN orders o ON o.id = j.order_id
           LEFT JOIN uploaded_files f ON f.id = j.file_id
           WHERE j.branch_id = ? AND j.status IN ('UPLOADED','PROCESSING','AWAITING_PAYMENT','PAYMENT_CONFIRMED','QUEUED','PRINTING','RECONCILE_REQUIRED','FAILED')
           ORDER BY j.created_at ASC`,
        )
        .all(branch.id);
      return sendJson(res, 200, { queue_paused: Boolean(branch.queue_paused), auto_print: Boolean(branch.auto_print), auto_balance: Boolean(branch.auto_balance), jobs });
    }

    if (method === "POST" && (path === "/api/queue/pause" || path === "/api/queue/resume")) {
      const ctx = requireAuth(req);
      const body = await readJsonBody(req);
      const branch = getDefaultBranch(body.branch_id);
      assertPermission(ctx, P.PRINTING_EXECUTE, { businessId: branch.business_id, branchId: branch.id });
      const paused = path.endsWith("/pause") ? 1 : 0;
      db.prepare("UPDATE branches SET queue_paused = ?, updated_at = ? WHERE id = ?").run(paused, new Date().toISOString(), branch.id);
      appendAuditLog(db, { businessId: branch.business_id, branchId: branch.id, actorUserId: ctx.user.id, action: paused ? "QUEUE_PAUSED" : "QUEUE_RESUMED" });
      return sendJson(res, 200, { queue_paused: Boolean(paused) });
    }

    if (method === "POST" && path === "/api/queue/process-next") {
      const ctx = requireAuth(req);
      const body = await readJsonBody(req);
      const branch = getDefaultBranch(body.branch_id);
      assertPermission(ctx, P.PRINTING_EXECUTE, { businessId: branch.business_id, branchId: branch.id });
      const outcome = await processNextQueuedJob(branch.id, ctx.user.id);
      return sendJson(res, 200, outcome);
    }

    const jobApproveMatch = path.match(/^\/api\/jobs\/([A-Za-z0-9\-]+)\/approve$/);
    if (method === "POST" && jobApproveMatch) {
      const ctx = requireAuth(req);
      const job = db.prepare("SELECT * FROM print_jobs WHERE id = ?").get(jobApproveMatch[1]);
      if (!job) throw new AppError("NOT_FOUND", "Job not found.", 404);
      assertPermission(ctx, P.ORDERS_APPROVE, { businessId: job.business_id, branchId: job.branch_id });
      const now = new Date().toISOString();
      db.prepare("UPDATE print_jobs SET status = 'QUEUED', updated_at = ? WHERE id = ?").run(now, job.id);
      db.prepare("UPDATE orders SET status = 'QUEUED', updated_at = ? WHERE id = ?").run(now, job.order_id);
      recordOrderEvent(job.order_id, ctx.user.id, "JOB_APPROVED_FOR_PRINT", job.status, "QUEUED");
      return sendJson(res, 200, { ok: true, status: "QUEUED" });
    }

    const jobRetryMatch = path.match(/^\/api\/jobs\/([A-Za-z0-9\-]+)\/retry$/);
    if (method === "POST" && jobRetryMatch) {
      const ctx = requireAuth(req);
      const job = db.prepare("SELECT * FROM print_jobs WHERE id = ?").get(jobRetryMatch[1]);
      if (!job) throw new AppError("NOT_FOUND", "Job not found.", 404);
      assertPermission(ctx, P.PRINTING_RETRY, { businessId: job.business_id, branchId: job.branch_id });
      if (job.status === "RECONCILE_REQUIRED") {
        throw new AppError("RECONCILE_FIRST", "Uncertain physical print must be reconciled before retrying.", 409);
      }
      if (!["FAILED"].includes(job.status)) {
        throw new AppError("INVALID_STATE", `Only FAILED jobs can be retried (current: ${job.status}).`, 400);
      }
      const now = new Date().toISOString();
      db.prepare("UPDATE print_jobs SET status = 'QUEUED', last_error = NULL, updated_at = ? WHERE id = ?").run(now, job.id);
      db.prepare("UPDATE orders SET status = 'QUEUED', updated_at = ? WHERE id = ?").run(now, job.order_id);
      recordOrderEvent(job.order_id, ctx.user.id, "JOB_RETRY_QUEUED", job.status, "QUEUED");
      return sendJson(res, 200, { ok: true, status: "QUEUED" });
    }

    const jobReconcileMatch = path.match(/^\/api\/jobs\/([A-Za-z0-9\-]+)\/reconcile$/);
    if (method === "POST" && jobReconcileMatch) {
      const ctx = requireAuth(req);
      const job = db.prepare("SELECT * FROM print_jobs WHERE id = ?").get(jobReconcileMatch[1]);
      if (!job) throw new AppError("NOT_FOUND", "Job not found.", 404);
      assertPermission(ctx, P.PRINTING_RECONCILE, { businessId: job.business_id, branchId: job.branch_id });
      const body = await readJsonBody(req);
      const resolution = String(body.resolution || "").toUpperCase();
      if (!["PRINTED", "NOT_PRINTED"].includes(resolution)) {
        throw new AppError("INVALID_RESOLUTION", "resolution must be PRINTED or NOT_PRINTED.", 400);
      }
      const now = new Date().toISOString();
      const nextStatus = resolution === "PRINTED" ? "COMPLETED" : "QUEUED";
      db.prepare("UPDATE print_jobs SET status = ?, last_error = NULL, completed_at = ?, updated_at = ? WHERE id = ?")
        .run(nextStatus, resolution === "PRINTED" ? now : null, now, job.id);
      db.prepare("UPDATE orders SET status = ?, updated_at = ? WHERE id = ?").run(nextStatus, now, job.order_id);
      appendAuditLog(db, {
        businessId: job.business_id,
        branchId: job.branch_id,
        actorUserId: ctx.user.id,
        action: "JOB_RECONCILED",
        targetType: "print_job",
        targetId: job.id,
        newValue: { resolution, next_status: nextStatus },
        reason: body.note || "Operator confirmed physical printer outcome",
      });
      return sendJson(res, 200, { ok: true, status: nextStatus });
    }

    // ── Printers ──
    if (method === "GET" && path === "/api/printers") {
      const ctx = requireAuth(req);
      assertPermission(ctx, P.PRINTERS_VIEW, { businessId: ctx.user.business_id });
      const branch = getDefaultBranch(url.searchParams.get("branch_id"));
      const printers = db.prepare("SELECT * FROM printers WHERE branch_id = ? ORDER BY priority ASC, name ASC").all(branch.id).map(parsePrinterRow);
      return sendJson(res, 200, { printers });
    }

    if (method === "POST" && path === "/api/printers/discover") {
      const ctx = requireAuth(req);
      const body = await readJsonBody(req);
      const branch = getDefaultBranch(body.branch_id);
      assertPermission(ctx, P.PRINTERS_MANAGE, { businessId: branch.business_id, branchId: branch.id });
      const printers = await discoverAndSyncPrinters(branch);
      return sendJson(res, 200, { printers });
    }

    if (method === "POST" && path === "/api/printers/refresh-telemetry") {
      const ctx = requireAuth(req);
      const body = await readJsonBody(req);
      const branch = getDefaultBranch(body.branch_id);
      assertPermission(ctx, P.PRINTERS_VIEW, { businessId: branch.business_id, branchId: branch.id });
      const printers = await refreshPrinterTelemetry(branch.id);
      return sendJson(res, 200, { printers });
    }

    const printerPatchMatch = path.match(/^\/api\/printers\/([A-Za-z0-9\-]+)$/);
    if (method === "PATCH" && printerPatchMatch) {
      const ctx = requireAuth(req);
      const printer = db.prepare("SELECT * FROM printers WHERE id = ?").get(printerPatchMatch[1]);
      if (!printer) throw new AppError("NOT_FOUND", "Printer not found.", 404);
      assertPermission(ctx, P.PRINTERS_MANAGE, { businessId: printer.business_id, branchId: printer.branch_id });
      const body = await readJsonBody(req);
      db.prepare(
        `UPDATE printers SET priority = ?, enabled = ?, supports_color = ?, supports_duplex = ?, supported_paper_sizes_json = ?, updated_at = ?
         WHERE id = ?`,
      ).run(
        body.priority !== undefined ? Number(body.priority) : printer.priority,
        body.enabled !== undefined ? (body.enabled ? 1 : 0) : printer.enabled,
        body.supports_color !== undefined ? (body.supports_color ? 1 : 0) : printer.supports_color,
        body.supports_duplex !== undefined ? (body.supports_duplex ? 1 : 0) : printer.supports_duplex,
        body.supported_paper_sizes ? JSON.stringify(body.supported_paper_sizes) : printer.supported_paper_sizes_json,
        new Date().toISOString(),
        printer.id,
      );
      return sendJson(res, 200, { printer: parsePrinterRow(db.prepare("SELECT * FROM printers WHERE id = ?").get(printer.id)) });
    }

    // ── Payments, Invoices, Refunds & Approvals ──
    const payMatch = path.match(/^\/api\/orders\/([A-Za-z0-9\-]+)\/payments$/);
    if (method === "POST" && payMatch) {
      const ctx = requireAuth(req);
      const order = db.prepare("SELECT * FROM orders WHERE id = ?").get(payMatch[1]);
      if (!order) throw new AppError("ORDER_NOT_FOUND", "Order not found.", 404);
      assertPermission(ctx, P.PAYMENTS_RECORD, { businessId: order.business_id, branchId: order.branch_id });
      const body = await readJsonBody(req);
      const methodType = String(body.method || "CASH").toUpperCase();
      if (!["CASH", "UPI", "ONLINE"].includes(methodType)) {
        throw new AppError("INVALID_METHOD", "Payment method must be CASH, UPI, or ONLINE.", 400);
      }
      const amount = Math.floor(Number(body.amount_paise));
      if (!Number.isSafeInteger(amount) || amount <= 0) {
        throw new AppError("INVALID_AMOUNT", "amount_paise must be a positive integer.", 400);
      }
      const idemp = body.idempotency_key ? String(body.idempotency_key).trim() : null;
      if (idemp) {
        const dup = db.prepare("SELECT * FROM payments WHERE idempotency_key = ?").get(idemp);
        if (dup) return sendJson(res, 200, { duplicate: true, payment: dup });
      }
      if (methodType === "ONLINE") {
        throw new AppError("SERVER_VERIFICATION_REQUIRED", "Online payments can only be confirmed via verified server-side webhook/provider check.", 400);
      }

      const paymentId = randomUUID();
      const now = new Date().toISOString();
      withTransaction(db, () => {
        db.prepare(
          `INSERT INTO payments (id, business_id, branch_id, order_id, method, amount_paise, status, provider_ref, idempotency_key, verified_server_side, recorded_by_user_id, note, created_at)
           VALUES (?, ?, ?, ?, ?, ?, 'CONFIRMED', ?, ?, 1, ?, ?, ?)`,
        ).run(paymentId, order.business_id, order.branch_id, order.id, methodType, amount, body.provider_ref || null, idemp, ctx.user.id, body.note || null, now);

        const newPaid = order.paid_paise + amount;
        const payStatus = newPaid >= order.total_paise ? "PAID" : "PARTIALLY_PAID";
        const nextOrderStatus = payStatus === "PAID" && order.status === "AWAITING_PAYMENT" ? "PAYMENT_CONFIRMED" : order.status;
        db.prepare("UPDATE orders SET paid_paise = ?, payment_status = ?, status = ?, updated_at = ? WHERE id = ?")
          .run(newPaid, payStatus, nextOrderStatus, now, order.id);
        recordOrderEvent(order.id, ctx.user.id, "PAYMENT_RECORDED", order.status, nextOrderStatus, { method: methodType, amount_paise: amount });
        appendAuditLog(db, {
          businessId: order.business_id,
          branchId: order.branch_id,
          actorUserId: ctx.user.id,
          action: "PAYMENT_RECORDED",
          targetType: "payment",
          targetId: paymentId,
          newValue: { order_id: order.id, method: methodType, amount_paise: amount, payment_status: payStatus },
        });
      });

      const updatedOrder = db.prepare("SELECT * FROM orders WHERE id = ?").get(order.id);
      const invoice = updatedOrder.payment_status === "PAID" ? ensureInvoice(updatedOrder, ctx.user.id) : null;
      return sendJson(res, 201, { payment: db.prepare("SELECT * FROM payments WHERE id = ?").get(paymentId), order: parseOrderRow(updatedOrder), invoice });
    }

    if (method === "POST" && path === "/api/payments/webhook") {
      const rawChunks = [];
      for await (const chunk of req) rawChunks.push(chunk);
      const rawBody = Buffer.concat(rawChunks).toString("utf8");
      const sig = req.headers["x-printsetu-signature"];
      if (!paymentWebhookSecret) {
        throw new AppError("WEBHOOK_NOT_CONFIGURED", "Payment webhook secret is not configured.", 503);
      }
      if (!verifyWebhookSignature(rawBody, sig, paymentWebhookSecret)) {
        throw new AppError("INVALID_SIGNATURE", "Webhook signature verification failed.", 401);
      }
      const payload = JSON.parse(rawBody);
      const providerRef = String(payload.provider_ref || "").trim();
      if (!providerRef) throw new AppError("INVALID_WEBHOOK", "provider_ref is required.", 400);
      const existing = db.prepare("SELECT * FROM payments WHERE provider_ref = ?").get(providerRef);
      if (existing) return sendJson(res, 200, { duplicate: true, payment_id: existing.id });

      const order = db.prepare("SELECT * FROM orders WHERE id = ?").get(payload.order_id);
      if (!order) throw new AppError("ORDER_NOT_FOUND", "Order not found.", 404);
      const amount = Math.floor(Number(payload.amount_paise));
      const now = new Date().toISOString();
      const paymentId = randomUUID();
      withTransaction(db, () => {
        db.prepare(
          `INSERT INTO payments (id, business_id, branch_id, order_id, method, amount_paise, status, provider, provider_ref, idempotency_key, verified_server_side, created_at)
           VALUES (?, ?, ?, ?, 'ONLINE', ?, 'CONFIRMED', ?, ?, ?, 1, ?)`,
        ).run(paymentId, order.business_id, order.branch_id, order.id, amount, payload.provider || "online", providerRef, `wh:${providerRef}`, now);
        const newPaid = order.paid_paise + amount;
        const payStatus = newPaid >= order.total_paise ? "PAID" : "PARTIALLY_PAID";
        const nextStatus = payStatus === "PAID" && order.status === "AWAITING_PAYMENT" ? "PAYMENT_CONFIRMED" : order.status;
        db.prepare("UPDATE orders SET paid_paise = ?, payment_status = ?, status = ?, updated_at = ? WHERE id = ?")
          .run(newPaid, payStatus, nextStatus, now, order.id);
        appendAuditLog(db, {
          businessId: order.business_id,
          branchId: order.branch_id,
          action: "PAYMENT_WEBHOOK_CONFIRMED",
          targetType: "payment",
          targetId: paymentId,
          newValue: { provider_ref: providerRef, amount_paise: amount },
        });
      });
      return sendJson(res, 200, { ok: true, payment_id: paymentId });
    }

    const invoiceMatch = path.match(/^\/api\/orders\/([A-Za-z0-9\-]+)\/invoice$/);
    if (method === "GET" && invoiceMatch) {
      const ctx = requireAuth(req);
      const order = db.prepare("SELECT * FROM orders WHERE id = ?").get(invoiceMatch[1]);
      if (!order) throw new AppError("ORDER_NOT_FOUND", "Order not found.", 404);
      assertPermission(ctx, P.ORDERS_VIEW, { businessId: order.business_id, branchId: order.branch_id });
      return sendJson(res, 200, { invoice: ensureInvoice(order, ctx.user.id) });
    }

    const refundMatch = path.match(/^\/api\/orders\/([A-Za-z0-9\-]+)\/refunds$/);
    if (method === "POST" && refundMatch) {
      const ctx = requireAuth(req);
      const order = db.prepare("SELECT * FROM orders WHERE id = ?").get(refundMatch[1]);
      if (!order) throw new AppError("ORDER_NOT_FOUND", "Order not found.", 404);
      assertPermission(ctx, P.REFUNDS_REQUEST, { businessId: order.business_id, branchId: order.branch_id });
      const body = await readJsonBody(req);
      const amount = Math.floor(Number(body.amount_paise));
      if (!Number.isSafeInteger(amount) || amount <= 0 || amount > order.paid_paise - order.refunded_paise) {
        throw new AppError("INVALID_REFUND", "Refund amount exceeds remaining refundable balance.", 400);
      }
      const reason = String(body.reason || "").trim();
      if (!reason) throw new AppError("REASON_REQUIRED", "Refund reason is required.", 400);

      const needsApproval = amount >= refundApprovalThresholdPaise || !ctx.effectivePermissions.has(P.REFUNDS_APPROVE);
      const refundId = randomUUID();
      const now = new Date().toISOString();

      if (needsApproval) {
        const approvalId = randomUUID();
        withTransaction(db, () => {
          db.prepare(
            `INSERT INTO refunds (id, business_id, branch_id, order_id, amount_paise, reason, status, requested_by_user_id, created_at)
             VALUES (?, ?, ?, ?, ?, ?, 'PENDING_APPROVAL', ?, ?)`,
          ).run(refundId, order.business_id, order.branch_id, order.id, amount, reason, ctx.user.id, now);
          db.prepare(
            `INSERT INTO approval_requests (id, business_id, branch_id, operation, target_type, target_id, payload_json, old_value_json, reason, status, requested_by_user_id, created_at)
             VALUES (?, ?, ?, 'REFUND', 'refund', ?, ?, ?, ?, 'PENDING', ?, ?)`,
          ).run(approvalId, order.business_id, order.branch_id, refundId, JSON.stringify({ order_id: order.id, amount_paise: amount }), JSON.stringify({ refunded_paise: order.refunded_paise }), reason, ctx.user.id, now);
          appendAuditLog(db, {
            businessId: order.business_id,
            branchId: order.branch_id,
            actorUserId: ctx.user.id,
            action: "REFUND_REQUESTED",
            targetType: "refund",
            targetId: refundId,
            newValue: { amount_paise: amount, approval_id: approvalId },
            reason,
          });
        });
        return sendJson(res, 202, { status: "PENDING_APPROVAL", refund_id: refundId, approval_id: approvalId });
      }

      withTransaction(db, () => {
        db.prepare(
          `INSERT INTO refunds (id, business_id, branch_id, order_id, amount_paise, reason, status, requested_by_user_id, approved_by_user_id, created_at, completed_at)
           VALUES (?, ?, ?, ?, ?, ?, 'COMPLETED', ?, ?, ?, ?)`,
        ).run(refundId, order.business_id, order.branch_id, order.id, amount, reason, ctx.user.id, ctx.user.id, now, now);
        const newRefunded = order.refunded_paise + amount;
        const payStatus = newRefunded >= order.paid_paise ? "REFUNDED" : "PARTIALLY_REFUNDED";
        db.prepare("UPDATE orders SET refunded_paise = ?, payment_status = ?, updated_at = ? WHERE id = ?").run(newRefunded, payStatus, now, order.id);
        appendAuditLog(db, {
          businessId: order.business_id,
          branchId: order.branch_id,
          actorUserId: ctx.user.id,
          action: "REFUND_COMPLETED",
          targetType: "refund",
          targetId: refundId,
          oldValue: { refunded_paise: order.refunded_paise },
          newValue: { refunded_paise: newRefunded, payment_status: payStatus },
          reason,
        });
      });
      return sendJson(res, 201, { status: "COMPLETED", refund_id: refundId });
    }

    if (method === "GET" && path === "/api/approvals") {
      const ctx = requireAuth(req);
      assertPermission(ctx, P.REFUNDS_APPROVE, { businessId: ctx.user.business_id });
      const rows = db.prepare("SELECT * FROM approval_requests WHERE business_id = ? ORDER BY created_at DESC LIMIT 100").all(ctx.user.business_id);
      return sendJson(res, 200, { approvals: rows });
    }

    const approvalDecideMatch = path.match(/^\/api\/approvals\/([A-Za-z0-9\-]+)\/decide$/);
    if (method === "POST" && approvalDecideMatch) {
      const ctx = requireAuth(req);
      const reqRow = db.prepare("SELECT * FROM approval_requests WHERE id = ?").get(approvalDecideMatch[1]);
      if (!reqRow) throw new AppError("NOT_FOUND", "Approval request not found.", 404);
      if (reqRow.operation === "REFUND") assertPermission(ctx, P.REFUNDS_APPROVE, { businessId: reqRow.business_id, branchId: reqRow.branch_id });
      else assertPermission(ctx, P.APPROVALS_DECIDE, { businessId: reqRow.business_id, branchId: reqRow.branch_id });
      assertSeparationOfDuties(reqRow.requested_by_user_id, ctx.user.id, reqRow.operation);
      if (reqRow.status !== "PENDING") throw new AppError("ALREADY_DECIDED", "Approval request already processed.", 409);

      const body = await readJsonBody(req);
      const decision = String(body.decision || "").toUpperCase();
      if (!["APPROVED", "REJECTED"].includes(decision)) throw new AppError("INVALID_DECISION", "decision must be APPROVED or REJECTED.", 400);
      const now = new Date().toISOString();

      withTransaction(db, () => {
        db.prepare("UPDATE approval_requests SET status = ?, decided_by_user_id = ?, decision_note = ?, decided_at = ? WHERE id = ?")
          .run(decision, ctx.user.id, body.note || null, now, reqRow.id);

        if (reqRow.operation === "REFUND" && reqRow.target_id) {
          const refund = db.prepare("SELECT * FROM refunds WHERE id = ?").get(reqRow.target_id);
          if (decision === "APPROVED" && refund) {
            const order = db.prepare("SELECT * FROM orders WHERE id = ?").get(refund.order_id);
            const newRefunded = order.refunded_paise + refund.amount_paise;
            const payStatus = newRefunded >= order.paid_paise ? "REFUNDED" : "PARTIALLY_REFUNDED";
            db.prepare("UPDATE refunds SET status = 'COMPLETED', approved_by_user_id = ?, completed_at = ? WHERE id = ?").run(ctx.user.id, now, refund.id);
            db.prepare("UPDATE orders SET refunded_paise = ?, payment_status = ?, updated_at = ? WHERE id = ?").run(newRefunded, payStatus, now, order.id);
          } else if (refund) {
            db.prepare("UPDATE refunds SET status = 'REJECTED', approved_by_user_id = ? WHERE id = ?").run(ctx.user.id, refund.id);
          }
        }
        appendAuditLog(db, {
          businessId: reqRow.business_id,
          branchId: reqRow.branch_id,
          actorUserId: ctx.user.id,
          action: `APPROVAL_${decision}`,
          targetType: "approval_request",
          targetId: reqRow.id,
          newValue: { operation: reqRow.operation, decision },
          reason: body.note || null,
        });
      });
      return sendJson(res, 200, { ok: true, decision });
    }

    // ── Pricing & Services Management ──
    if (method === "GET" && path === "/api/pricing") {
      const ctx = requireAuth(req);
      assertPermission(ctx, P.PRICING_VIEW, { businessId: ctx.user.business_id });
      const branch = getDefaultBranch(url.searchParams.get("branch_id"));
      const services = db.prepare("SELECT * FROM extra_services WHERE branch_id = ? ORDER BY sort_order ASC").all(branch.id);
      return sendJson(res, 200, { branch_id: branch.id, pricing: JSON.parse(branch.pricing_config_json), extra_services: services });
    }

    if (method === "PUT" && path === "/api/pricing") {
      const ctx = requireAuth(req);
      const body = await readJsonBody(req);
      const branch = getDefaultBranch(body.branch_id);
      assertPermission(ctx, P.PRICING_MODIFY, { businessId: branch.business_id, branchId: branch.id });
      const oldCfg = JSON.parse(branch.pricing_config_json);
      const nextCfg = { ...DEFAULT_PRICING_CONFIG, ...oldCfg, ...(body.pricing || {}) };
      db.prepare("UPDATE branches SET pricing_config_json = ?, updated_at = ? WHERE id = ?")
        .run(JSON.stringify(nextCfg), new Date().toISOString(), branch.id);
      appendAuditLog(db, {
        businessId: branch.business_id,
        branchId: branch.id,
        actorUserId: ctx.user.id,
        action: "PRICING_UPDATED",
        targetType: "branch",
        targetId: branch.id,
        oldValue: oldCfg,
        newValue: nextCfg,
      });
      return sendJson(res, 200, { ok: true, pricing: nextCfg });
    }

    if (method === "POST" && path === "/api/services") {
      const ctx = requireAuth(req);
      const body = await readJsonBody(req);
      const branch = getDefaultBranch(body.branch_id);
      assertPermission(ctx, P.PRICING_MODIFY, { businessId: branch.business_id, branchId: branch.id });
      const key = String(body.service_key || "").toUpperCase().replace(/[^A-Z0-9_]/g, "");
      const unit = String(body.price_unit || "ORDER").toUpperCase();
      const price = Math.floor(Number(body.price_paise));
      if (!key || !["ORDER", "COPY", "PAGE"].includes(unit) || price < 0) {
        throw new AppError("INVALID_SERVICE", "Invalid extra service configuration.", 400);
      }
      db.prepare(
        `INSERT INTO extra_services (id, business_id, branch_id, service_key, label, price_paise, price_unit, enabled, sort_order, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(branch_id, service_key) DO UPDATE SET label = excluded.label, price_paise = excluded.price_paise, price_unit = excluded.price_unit, enabled = excluded.enabled, updated_at = excluded.updated_at`,
      ).run(randomUUID(), branch.business_id, branch.id, key, String(body.label || key).slice(0, 60), price, unit, body.enabled === false ? 0 : 1, Number(body.sort_order) || 10, new Date().toISOString());
      return sendJson(res, 200, { ok: true });
    }

    // ── Branches, Staff, Roles & Overrides ──
    if (method === "GET" && path === "/api/branches") {
      const ctx = requireAuth(req);
      const rows = db.prepare("SELECT id, business_id, name, code, address, contact_phone, is_open, auto_print, auto_balance, queue_paused FROM branches WHERE business_id = ?").all(ctx.user.business_id);
      return sendJson(res, 200, { branches: rows });
    }

    if (method === "POST" && path === "/api/branches") {
      const ctx = requireAuth(req);
      assertPermission(ctx, P.BRANCHES_MANAGE, { businessId: ctx.user.business_id });
      const body = await readJsonBody(req);
      const code = String(body.code || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 10);
      if (!body.name || !code) throw new AppError("INVALID_INPUT", "name and code are required.", 400);
      const id = randomUUID();
      const now = new Date().toISOString();
      db.prepare(
        `INSERT INTO branches (id, business_id, name, code, address, contact_phone, pricing_config_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(id, ctx.user.business_id, String(body.name).slice(0, 80), code, body.address || null, body.contact_phone || null, getDefaultBranchPricingJson(), now, now);
      seedDefaultExtraServices(db, ctx.user.business_id, id);
      db.prepare("UPDATE businesses SET single_shop_mode = 0, updated_at = ? WHERE id = ?").run(now, ctx.user.business_id);
      appendAuditLog(db, { businessId: ctx.user.business_id, branchId: id, actorUserId: ctx.user.id, action: "BRANCH_CREATED", targetType: "branch", targetId: id, newValue: { name: body.name, code } });
      return sendJson(res, 201, { branch: db.prepare("SELECT id, business_id, name, code, address, is_open FROM branches WHERE id = ?").get(id) });
    }

    const branchPatchMatch = path.match(/^\/api\/branches\/([A-Za-z0-9\-]+)$/);
    if (method === "PATCH" && branchPatchMatch) {
      const ctx = requireAuth(req);
      const branch = db.prepare("SELECT * FROM branches WHERE id = ?").get(branchPatchMatch[1]);
      if (!branch) throw new AppError("NOT_FOUND", "Branch not found.", 404);
      assertPermission(ctx, P.SETTINGS_MANAGE, { businessId: branch.business_id, branchId: branch.id });
      const body = await readJsonBody(req);
      db.prepare("UPDATE branches SET is_open = ?, auto_print = ?, auto_balance = ?, updated_at = ? WHERE id = ?")
        .run(
          body.is_open !== undefined ? (body.is_open ? 1 : 0) : branch.is_open,
          body.auto_print !== undefined ? (body.auto_print ? 1 : 0) : branch.auto_print,
          body.auto_balance !== undefined ? (body.auto_balance ? 1 : 0) : branch.auto_balance,
          new Date().toISOString(),
          branch.id,
        );
      return sendJson(res, 200, { ok: true });
    }

    if (method === "GET" && path === "/api/staff") {
      const ctx = requireAuth(req);
      assertPermission(ctx, P.STAFF_MANAGE, { businessId: ctx.user.business_id });
      const users = db.prepare("SELECT id, email, full_name, phone, is_active, last_login_at, created_at FROM users WHERE business_id = ?").all(ctx.user.business_id);
      const withRoles = users.map((u) => ({
        ...u,
        is_active: Boolean(u.is_active),
        assignments: db.prepare("SELECT id, role_code, branch_id, expires_at FROM user_role_assignments WHERE user_id = ?").all(u.id),
      }));
      return sendJson(res, 200, { staff: withRoles });
    }

    if (method === "POST" && path === "/api/staff") {
      const ctx = requireAuth(req);
      assertPermission(ctx, P.STAFF_MANAGE, { businessId: ctx.user.business_id });
      const body = await readJsonBody(req);
      const roleCode = String(body.role_code || ROLES.COUNTER_OPERATOR).toUpperCase();
      const targetPerms = loadCustomRoleMap(ctx.user.business_id).get(roleCode) || DEFAULT_ROLE_TEMPLATES[roleCode];
      if (!targetPerms) throw new AppError("INVALID_ROLE", `Unknown role: ${roleCode}.`, 400);
      assertDelegationAllowed(ctx, targetPerms);

      const userId = randomUUID();
      const now = new Date().toISOString();
      const pwHash = hashPassword(body.password);
      withTransaction(db, () => {
        db.prepare(
          `INSERT INTO users (id, business_id, email, full_name, phone, password_hash, is_active, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`,
        ).run(userId, ctx.user.business_id, String(body.email).trim().toLowerCase(), String(body.full_name || "").trim(), body.phone || null, pwHash, now, now);
        db.prepare(
          `INSERT INTO user_role_assignments (id, user_id, business_id, branch_id, role_code, granted_by, expires_at, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(randomUUID(), userId, ctx.user.business_id, body.branch_id || null, roleCode, ctx.user.id, body.expires_at || null, now);
        appendAuditLog(db, {
          businessId: ctx.user.business_id,
          branchId: body.branch_id || null,
          actorUserId: ctx.user.id,
          action: "STAFF_CREATED",
          targetType: "user",
          targetId: userId,
          newValue: { email: body.email, role_code: roleCode, branch_id: body.branch_id || null },
        });
      });
      return sendJson(res, 201, { id: userId, email: String(body.email).trim().toLowerCase(), role_code: roleCode });
    }

    const staffDeactMatch = path.match(/^\/api\/staff\/([A-Za-z0-9\-]+)\/deactivate$/);
    if (method === "POST" && staffDeactMatch) {
      const ctx = requireAuth(req);
      assertPermission(ctx, P.STAFF_MANAGE, { businessId: ctx.user.business_id });
      const target = db.prepare("SELECT * FROM users WHERE id = ? AND business_id = ?").get(staffDeactMatch[1], ctx.user.business_id);
      if (!target) throw new AppError("NOT_FOUND", "User not found.", 404);
      const now = new Date().toISOString();
      db.prepare("UPDATE users SET is_active = 0, updated_at = ? WHERE id = ?").run(now, target.id);
      db.prepare("UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL").run(now, target.id);
      appendAuditLog(db, { businessId: ctx.user.business_id, actorUserId: ctx.user.id, action: "STAFF_DEACTIVATED", targetType: "user", targetId: target.id });
      return sendJson(res, 200, { ok: true });
    }

    const staffOvMatch = path.match(/^\/api\/staff\/([A-Za-z0-9\-]+)\/overrides$/);
    if (method === "POST" && staffOvMatch) {
      const ctx = requireAuth(req);
      assertPermission(ctx, P.ROLES_MANAGE, { businessId: ctx.user.business_id });
      const body = await readJsonBody(req);
      const permKey = String(body.permission_key || "");
      const effect = String(body.effect || "ALLOW").toUpperCase();
      if (!["ALLOW", "DENY"].includes(effect)) throw new AppError("INVALID_EFFECT", "effect must be ALLOW or DENY.", 400);
      if (effect === "ALLOW") assertDelegationAllowed(ctx, [permKey]);
      db.prepare(
        `INSERT INTO user_permission_overrides (id, user_id, branch_id, permission_key, effect, reason, granted_by, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(randomUUID(), staffOvMatch[1], body.branch_id || null, permKey, effect, body.reason || null, ctx.user.id, body.expires_at || null, new Date().toISOString());
      appendAuditLog(db, { businessId: ctx.user.business_id, actorUserId: ctx.user.id, action: "PERMISSION_OVERRIDE_ADDED", targetType: "user", targetId: staffOvMatch[1], newValue: { permKey, effect } });
      return sendJson(res, 201, { ok: true });
    }

    // ── Ownership transfer (Owner only) ──
    if (method === "POST" && path === "/api/business/transfer-ownership") {
      const ctx = requireAuth(req);
      assertPermission(ctx, P.OWNERSHIP_TRANSFER, { businessId: ctx.user.business_id });
      const body = await readJsonBody(req);
      const newOwner = db.prepare("SELECT * FROM users WHERE id = ? AND business_id = ? AND is_active = 1").get(body.new_owner_user_id, ctx.user.business_id);
      if (!newOwner) throw new AppError("NOT_FOUND", "Target active user not found.", 404);
      const now = new Date().toISOString();
      withTransaction(db, () => {
        db.prepare("DELETE FROM user_role_assignments WHERE user_id = ? AND role_code = ?").run(ctx.user.id, ROLES.BUSINESS_OWNER);
        db.prepare("INSERT INTO user_role_assignments (id, user_id, business_id, role_code, granted_by, created_at) VALUES (?, ?, ?, ?, ?, ?)")
          .run(randomUUID(), newOwner.id, ctx.user.business_id, ROLES.BUSINESS_OWNER, ctx.user.id, now);
        appendAuditLog(db, {
          businessId: ctx.user.business_id,
          actorUserId: ctx.user.id,
          action: "OWNERSHIP_TRANSFERRED",
          targetType: "business",
          targetId: ctx.user.business_id,
          oldValue: { owner_user_id: ctx.user.id },
          newValue: { owner_user_id: newOwner.id },
          reason: body.reason || null,
        });
      });
      return sendJson(res, 200, { ok: true, new_owner_user_id: newOwner.id });
    }

    // ── Device Pairing ──
    if (method === "GET" && path === "/api/devices") {
      const ctx = requireAuth(req);
      assertPermission(ctx, P.DEVICES_MANAGE, { businessId: ctx.user.business_id });
      const rows = db.prepare("SELECT id, branch_id, name, device_type, scopes_json, last_seen_at, revoked_at, created_at FROM paired_devices WHERE business_id = ?").all(ctx.user.business_id);
      return sendJson(res, 200, { devices: rows });
    }

    if (method === "POST" && path === "/api/devices/pair") {
      const ctx = requireAuth(req);
      assertPermission(ctx, P.DEVICES_MANAGE, { businessId: ctx.user.business_id });
      const body = await readJsonBody(req);
      const branch = getDefaultBranch(body.branch_id);
      const scopes = Array.isArray(body.scopes) && body.scopes.length ? body.scopes : [P.ORDERS_VIEW, P.ORDERS_CREATE, P.PRINTING_EXECUTE, P.PRINTERS_VIEW];
      assertDelegationAllowed(ctx, scopes);
      const tok = generateOpaqueToken("dev_");
      const id = randomUUID();
      db.prepare(
        `INSERT INTO paired_devices (id, business_id, branch_id, name, device_type, token_hash, scopes_json, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(id, branch.business_id, branch.id, String(body.name || "Android Counter").slice(0, 80), body.device_type || "ANDROID_COUNTER", tok.hash, JSON.stringify(scopes), ctx.user.id, new Date().toISOString());
      appendAuditLog(db, { businessId: branch.business_id, branchId: branch.id, actorUserId: ctx.user.id, action: "DEVICE_PAIRED", targetType: "device", targetId: id, newValue: { name: body.name, scopes } });
      return sendJson(res, 201, { id, device_token: tok.token, scopes });
    }

    // ── Inventory ──
    if (method === "GET" && path === "/api/inventory") {
      const ctx = requireAuth(req);
      assertPermission(ctx, P.INVENTORY_MANAGE, { businessId: ctx.user.business_id });
      const rows = db.prepare("SELECT * FROM inventory_items WHERE business_id = ? ORDER BY name ASC").all(ctx.user.business_id);
      return sendJson(res, 200, { items: rows.map((r) => ({ ...r, low_stock: r.quantity <= r.reorder_threshold })) });
    }

    if (method === "POST" && path === "/api/inventory") {
      const ctx = requireAuth(req);
      assertPermission(ctx, P.INVENTORY_MANAGE, { businessId: ctx.user.business_id });
      const body = await readJsonBody(req);
      const branch = getDefaultBranch(body.branch_id);
      const id = randomUUID();
      const now = new Date().toISOString();
      db.prepare(
        `INSERT INTO inventory_items (id, business_id, branch_id, sku, name, category, unit, quantity, reorder_threshold, supplier_name, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(id, branch.business_id, branch.id, String(body.sku).toUpperCase(), String(body.name), String(body.category || "PAPER").toUpperCase(), body.unit || "pack", Number(body.quantity) || 0, Number(body.reorder_threshold) || 2, body.supplier_name || null, now);
      return sendJson(res, 201, { id });
    }

    // ── Verified Loyalty (OTP-gated; public hash never accepted as identity) ──
    if (method === "POST" && path === "/api/loyalty/request-otp") {
      const body = await readJsonBody(req);
      const branch = getDefaultBranch(body.branch_id);
      const biz = db.prepare("SELECT * FROM businesses WHERE id = ?").get(branch.business_id);
      if (!biz.loyalty_enabled) throw new AppError("LOYALTY_DISABLED", "Loyalty program is disabled for this shop.", 403);
      const phone = normalizeIndianPhone(body.phone);
      if (!phone) throw new AppError("INVALID_PHONE", "Provide a valid phone number.", 400);
      const code = generateOtpCode();
      const challengeId = randomUUID();
      db.prepare(
        `INSERT INTO loyalty_otp_challenges (id, business_id, phone, code_hash, purpose, expires_at, created_at)
         VALUES (?, ?, ?, ?, 'VERIFY_PHONE', ?, ?)`,
      ).run(challengeId, biz.id, phone, hashToken(`${challengeId}:${code}`), new Date(Date.now() + 10 * 60 * 1000).toISOString(), new Date().toISOString());
      // Return dev_otp only in dry-run mode (real deployments deliver via SMS/WhatsApp provider)
      return sendJson(res, 200, {
        challenge_id: challengeId,
        message: "OTP challenge created. Delivery requires a configured SMS/WhatsApp provider.",
        ...(dryRun ? { dev_otp: code } : {}),
      });
    }

    if (method === "POST" && path === "/api/loyalty/verify-otp") {
      const body = await readJsonBody(req);
      const ch = db.prepare("SELECT * FROM loyalty_otp_challenges WHERE id = ? AND consumed_at IS NULL").get(body.challenge_id);
      if (!ch || Date.parse(ch.expires_at) <= Date.now()) throw new AppError("OTP_EXPIRED", "OTP challenge expired or invalid.", 400);
      if (ch.attempts >= 5) throw new AppError("OTP_LOCKED", "Too many OTP attempts.", 429);
      const expected = hashToken(`${ch.id}:${String(body.code || "").trim()}`);
      if (expected !== ch.code_hash) {
        db.prepare("UPDATE loyalty_otp_challenges SET attempts = attempts + 1 WHERE id = ?").run(ch.id);
        throw new AppError("OTP_INVALID", "Incorrect OTP code.", 400);
      }
      const now = new Date().toISOString();
      db.prepare("UPDATE loyalty_otp_challenges SET consumed_at = ? WHERE id = ?").run(now, ch.id);
      let customer = db.prepare("SELECT * FROM customers WHERE business_id = ? AND phone = ?").get(ch.business_id, ch.phone);
      if (!customer) {
        const cid = randomUUID();
        db.prepare("INSERT INTO customers (id, business_id, phone, phone_verified_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)").run(cid, ch.business_id, ch.phone, now, now, now);
        db.prepare("INSERT INTO loyalty_accounts (id, business_id, customer_id, updated_at) VALUES (?, ?, ?, ?)").run(randomUUID(), ch.business_id, cid, now);
        customer = db.prepare("SELECT * FROM customers WHERE id = ?").get(cid);
      } else {
        db.prepare("UPDATE customers SET phone_verified_at = ?, updated_at = ? WHERE id = ?").run(now, now, customer.id);
      }
      const loyalty = db.prepare("SELECT * FROM loyalty_accounts WHERE customer_id = ?").get(customer.id);
      const sessionTok = generateOpaqueToken("loy_");
      return sendJson(res, 200, { verified: true, customer_id: customer.id, loyalty, session_hint: sessionTok.hash.slice(0, 16) });
    }

    // ── ID Card Templates & Document Utilities ──
    if (method === "GET" && path === "/api/id-templates") {
      const ctx = requireAuth(req);
      const rows = db.prepare("SELECT * FROM id_card_templates WHERE business_id = ? ORDER BY updated_at DESC").all(ctx.user.business_id);
      return sendJson(res, 200, { templates: rows.map((r) => ({ ...r, fields_schema: JSON.parse(r.fields_schema_json || "[]") })) });
    }

    if (method === "POST" && path === "/api/id-templates") {
      const ctx = requireAuth(req);
      assertPermission(ctx, P.ORDERS_CREATE, { businessId: ctx.user.business_id });
      const body = await readJsonBody(req);
      const id = randomUUID();
      const now = new Date().toISOString();
      db.prepare(
        `INSERT INTO id_card_templates (id, business_id, name, width_mm, height_mm, primary_color, fields_schema_json, back_instructions, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(id, ctx.user.business_id, String(body.name || "Custom ID Card"), Number(body.width_mm) || 85.6, Number(body.height_mm) || 54, body.primary_color || "#0f766e", JSON.stringify(body.fields_schema || []), body.back_instructions || null, now, now);
      return sendJson(res, 201, { id });
    }

    if (method === "POST" && path === "/api/tools/passport-layout") {
      const body = await readJsonBody(req);
      return sendJson(res, 200, { layout: calculatePassportSheetLayout(body) });
    }

    if (method === "POST" && path === "/api/tools/id-card-pdf") {
      const body = await readJsonBody(req);
      const pdfBytes = await renderIdCardPdf(body);
      setSecurityHeaders(res);
      res.writeHead(200, { "content-type": "application/pdf", "content-length": pdfBytes.length, "content-disposition": 'attachment; filename="id-cards.pdf"' });
      return res.end(Buffer.from(pdfBytes));
    }

    if (method === "GET" && path === "/api/tools/signature-notice") {
      return sendJson(res, 200, SIGNATURE_CAPABILITY_NOTICE);
    }

    // ── Reports & CSV Export ──
    if (method === "GET" && (path === "/api/reports/summary" || path === "/api/reports/export.csv")) {
      const ctx = requireAuth(req);
      const wantsFinancial = path.endsWith(".csv") || url.searchParams.get("financial") !== "0";
      if (wantsFinancial) assertPermission(ctx, P.REPORTS_FINANCIAL_VIEW, { businessId: ctx.user.business_id });
      else assertPermission(ctx, P.REPORTS_OPS_VIEW, { businessId: ctx.user.business_id });

      const from = url.searchParams.get("from") || "1970-01-01";
      const to = url.searchParams.get("to") || "2999-12-31";
      const byStatus = db
        .prepare("SELECT status, COUNT(*) as count FROM orders WHERE business_id = ? AND date(created_at) BETWEEN date(?) AND date(?) GROUP BY status")
        .all(ctx.user.business_id, from, to);
      const revenue = db
        .prepare(
          `SELECT COALESCE(SUM(total_paise),0) as total_billed_paise,
                  COALESCE(SUM(paid_paise),0) as total_paid_paise,
                  COALESCE(SUM(refunded_paise),0) as total_refunded_paise,
                  COUNT(*) as order_count
           FROM orders WHERE business_id = ? AND date(created_at) BETWEEN date(?) AND date(?)`,
        )
        .get(ctx.user.business_id, from, to);
      const byPaymentMethod = db
        .prepare("SELECT method, SUM(amount_paise) as amount_paise, COUNT(*) as count FROM payments WHERE business_id = ? AND status = 'CONFIRMED' AND date(created_at) BETWEEN date(?) AND date(?) GROUP BY method")
        .all(ctx.user.business_id, from, to);

      if (path.endsWith(".csv")) {
        const rows = db
          .prepare("SELECT token_number, source_type, status, payment_status, subtotal_paise, discount_paise, tax_paise, total_paise, paid_paise, refunded_paise, created_at FROM orders WHERE business_id = ? AND date(created_at) BETWEEN date(?) AND date(?) ORDER BY created_at DESC")
          .all(ctx.user.business_id, from, to);
        const header = "token_number,source_type,status,payment_status,subtotal_paise,discount_paise,tax_paise,total_paise,paid_paise,refunded_paise,created_at";
        const csv = [header, ...rows.map((r) => [r.token_number, r.source_type, r.status, r.payment_status, r.subtotal_paise, r.discount_paise, r.tax_paise, r.total_paise, r.paid_paise, r.refunded_paise, r.created_at].map(csvEscape).join(","))].join("\n");
        setSecurityHeaders(res);
        res.writeHead(200, { "content-type": "text/csv; charset=utf-8", "content-disposition": 'attachment; filename="printsetu-report.csv"' });
        return res.end(csv);
      }

      return sendJson(res, 200, {
        range: { from, to },
        revenue: { ...revenue, outstanding_paise: Math.max(0, revenue.total_billed_paise - revenue.total_paid_paise) },
        by_status: byStatus,
        by_payment_method: byPaymentMethod,
      });
    }

    // ── Audit Log & Integrity Check ──
    if (method === "GET" && path === "/api/audit") {
      const ctx = requireAuth(req);
      assertPermission(ctx, P.AUDIT_VIEW, { businessId: ctx.user.business_id });
      const rows = db.prepare("SELECT * FROM audit_logs WHERE business_id = ? OR business_id IS NULL ORDER BY seq DESC LIMIT 200").all(ctx.user.business_id);
      return sendJson(res, 200, { logs: rows });
    }

    if (method === "GET" && path === "/api/audit/verify") {
      const ctx = requireAuth(req);
      assertPermission(ctx, P.AUDIT_VIEW, { businessId: ctx.user.business_id });
      return sendJson(res, 200, verifyAuditChain(db));
    }

    // ── Backups ──
    if (method === "GET" && path === "/api/backups") {
      const ctx = requireAuth(req);
      assertPermission(ctx, P.BACKUP_CREATE, { businessId: ctx.user.business_id });
      const rows = db.prepare("SELECT * FROM backup_logs ORDER BY created_at DESC LIMIT 50").all();
      return sendJson(res, 200, { backups: rows, integrity: checkDatabaseIntegrity(db) });
    }

    if (method === "POST" && path === "/api/backups") {
      const ctx = requireAuth(req);
      assertPermission(ctx, P.BACKUP_CREATE, { businessId: ctx.user.business_id });
      const body = await readJsonBody(req);
      const backup = createVerifiedBackup(db, backupDir, { actorUserId: ctx.user.id, note: body.note || "Manual backup via API" });
      appendAuditLog(db, { businessId: ctx.user.business_id, actorUserId: ctx.user.id, action: "BACKUP_CREATED", targetType: "backup", newValue: { sha256: backup.sha256, integrity_ok: backup.integrity.ok } });
      return sendJson(res, 201, backup);
    }

    // ── Support Diagnostics (zero access to private files or finances!) ──
    if (method === "GET" && path === "/api/support/diagnostics") {
      const ctx = requireAuth(req);
      assertPermission(ctx, P.SUPPORT_DIAGNOSTICS);
      return sendJson(res, 200, {
        product: "PrintSetu",
        version: AGENT_VERSION,
        node: process.version,
        platform: process.platform,
        db_integrity: checkDatabaseIntegrity(db),
        audit_chain: verifyAuditChain(db),
        sync_configured: cloudSync.isConfigured(),
        pending_sync_items: db.prepare("SELECT COUNT(*) as c FROM sync_queue WHERE status IN ('PENDING','RETRY')").get().c,
      });
    }

    // ── Updates info, in-app download (SHA-256 verified), apply & restart ──
    if (method === "GET" && path === "/api/updates") {
      const logs = db.prepare("SELECT * FROM update_logs ORDER BY created_at DESC LIMIT 20").all();
      return sendJson(res, 200, {
        current_version: AGENT_VERSION,
        channel: "stable",
        update_feed_configured: Boolean(options.updateFeedUrl || process.env.PRINTSETU_UPDATE_FEED_URL),
        feed_url: updateFeedUrl,
        state: { ...updateState, file_path: undefined, ready: updateState.state === "READY" },
        logs,
      });
    }

    if (method === "GET" && path === "/api/updates/status") {
      return sendJson(res, 200, {
        current_version: AGENT_VERSION,
        state: updateState.state,
        percent: updateState.percent,
        downloaded: updateState.downloaded,
        total: updateState.total,
        version: updateState.version,
        sha256: updateState.sha256,
        ready: updateState.state === "READY" && Boolean(updateState.file_path && existsSync(updateState.file_path)),
        relaunch_required: updateState.relaunch_required,
        error: updateState.error,
      });
    }

    if (method === "GET" && path === "/api/updates/check") {
      try {
        const resp = await fetch(`${updateFeedUrl}${updateFeedUrl.includes("?") ? "&" : "?"}t=${Date.now()}`, {
          signal: AbortSignal.timeout(8000),
        });
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const manifest = await resp.json();
        const remoteWinVer = manifest?.windows?.version || manifest?.release_tag || "";
        const updateAvailable = Boolean(remoteWinVer && compareVersions(remoteWinVer, AGENT_VERSION) > 0);
        return sendJson(res, 200, {
          ok: true,
          current_version: AGENT_VERSION,
          feed_url: updateFeedUrl,
          release_tag: manifest?.release_tag || null,
          release_url: manifest?.release_url || null,
          published_at: manifest?.published_at || null,
          update_available: updateAvailable,
          windows: manifest?.windows || null,
          shop: manifest?.shop || null,
          admin: manifest?.admin || null,
          android: manifest?.android || null,
          downloads_page: manifest?.downloads_page || "https://doctor4tech.github.io/PrintSetu/downloads.html",
        });
      } catch (err) {
        return sendJson(res, 200, {
          ok: false,
          current_version: AGENT_VERSION,
          feed_url: updateFeedUrl,
          error: err?.message || "Could not reach update feed",
          downloads_page: "https://doctor4tech.github.io/PrintSetu/downloads.html",
        });
      }
    }

    if (method === "POST" && path === "/api/updates/download") {
      const ctx = requireAuth(req);
      assertPermission(ctx, P.SETTINGS_MANAGE, { businessId: ctx.user.business_id });
      if (updateState.state === "DOWNLOADING") {
        return sendJson(res, 409, { error: "Update download is already in progress.", code: "DOWNLOAD_IN_PROGRESS" });
      }
      const resp = await fetch(`${updateFeedUrl}${updateFeedUrl.includes("?") ? "&" : "?"}t=${Date.now()}`, {
        signal: AbortSignal.timeout(10000),
      });
      if (!resp.ok) throw new AppError("UPDATE_FEED_ERROR", `Could not fetch update feed (HTTP ${resp.status})`, 502);
      const manifest = await resp.json();
      const win = manifest?.windows;
      if (!win?.url) throw new AppError("NO_WINDOWS_UPDATE", "No Windows installer URL found in update feed.", 404);
      const targetUrl = String(win.url);
      if (!targetUrl.startsWith("https://") && !(allowHttpUpdates && targetUrl.startsWith("http://127.0.0.1"))) {
        throw new AppError("INSECURE_UPDATE_URL", "Update URL must use HTTPS.", 400);
      }

      let expectedSha = "";
      if (win.sha256_url) {
        const shaUrl = String(win.sha256_url);
        if (shaUrl.startsWith("https://") || (allowHttpUpdates && shaUrl.startsWith("http://127.0.0.1"))) {
          const sr = await fetch(shaUrl, { signal: AbortSignal.timeout(10000) });
          if (!sr.ok) throw new AppError("SHA_FETCH_FAILED", `Could not fetch installer checksum (HTTP ${sr.status})`, 502);
          expectedSha = (await sr.text()).trim().split(/\s+/)[0].toLowerCase();
        }
      }

      const safeVer = String(win.version || manifest.release_tag || "latest").replace(/[^a-zA-Z0-9._-]/g, "_");
      const outPath = join(updatesDir, `PrintSetu-Setup-${safeVer}.exe`);
      updateState = { state: "DOWNLOADING", percent: 0, downloaded: 0, total: Number(win.size_bytes || 0), version: String(win.version || safeVer), sha256: null, file_path: null, error: null, relaunch_required: false };

      try {
        const dlRes = await fetch(targetUrl, { signal: AbortSignal.timeout(120000) });
        if (!dlRes.ok || !dlRes.body) throw new Error(`Download failed (HTTP ${dlRes.status})`);
        const total = Number(dlRes.headers.get("content-length") || win.size_bytes || 0);
        updateState.total = total;
        const hash = createHash("sha256");
        const chunks = [];
        let downloaded = 0;
        for await (const chunk of dlRes.body) {
          const buf = Buffer.from(chunk);
          chunks.push(buf);
          hash.update(buf);
          downloaded += buf.length;
          updateState.downloaded = downloaded;
          updateState.percent = total > 0 ? Math.min(100, Math.round((downloaded * 100) / total)) : 0;
        }
        const actualSha = hash.digest("hex").toLowerCase();
        if (expectedSha && actualSha !== expectedSha) {
          throw new AppError("CHECKSUM_MISMATCH", "Downloaded installer failed SHA-256 verification and was rejected.", 422);
        }
        writeFileSync(outPath, Buffer.concat(chunks));
        updateState = {
          state: "READY",
          percent: 100,
          downloaded,
          total: downloaded,
          version: String(win.version || safeVer),
          sha256: actualSha,
          file_path: outPath,
          error: null,
          relaunch_required: true,
        };
        db.prepare("INSERT INTO update_logs (id, from_version, to_version, status, detail, created_at) VALUES (?,?,?,?,?,?)")
          .run(randomUUID(), AGENT_VERSION, updateState.version, "DOWNLOADED", `sha256=${actualSha}; bytes=${downloaded}`, new Date().toISOString());
        appendAuditLog(db, { businessId: ctx.user.business_id, actorUserId: ctx.user.id, action: "UPDATE_DOWNLOADED", targetType: "update", newValue: { version: updateState.version, sha256: actualSha, bytes: downloaded } });
        return sendJson(res, 200, { ok: true, state: "READY", version: updateState.version, sha256: actualSha, bytes: downloaded, verified: Boolean(expectedSha), relaunch_required: true });
      } catch (err) {
        if (existsSync(outPath)) { try { unlinkSync(outPath); } catch {} }
        updateState = { ...updateState, state: "ERROR", error: err?.message || "Download failed", file_path: null, relaunch_required: false };
        throw err instanceof AppError ? err : new AppError("UPDATE_DOWNLOAD_FAILED", err?.message || "Download failed", 502);
      }
    }

    if (method === "POST" && path === "/api/updates/apply") {
      const ctx = requireAuth(req);
      assertPermission(ctx, P.SETTINGS_MANAGE, { businessId: ctx.user.business_id });
      if (updateState.state !== "READY" || !updateState.file_path || !existsSync(updateState.file_path)) {
        throw new AppError("UPDATE_NOT_READY", "Download and verify the update first.", 409);
      }
      const installerPath = updateState.file_path;
      const targetVersion = updateState.version;
      const sz = statSync(installerPath).size;
      if (sz < 1) throw new AppError("UPDATE_EMPTY", "Downloaded installer file is empty.", 422);

      db.prepare("INSERT INTO update_logs (id, from_version, to_version, status, detail, created_at) VALUES (?,?,?,?,?,?)")
        .run(randomUUID(), AGENT_VERSION, targetVersion, "INSTALLING", `Launched ${installerPath}`, new Date().toISOString());
      appendAuditLog(db, { businessId: ctx.user.business_id, actorUserId: ctx.user.id, action: "UPDATE_APPLY_STARTED", targetType: "update", newValue: { from: AGENT_VERSION, to: targetVersion } });
      updateState = { ...updateState, state: "INSTALLING", relaunch_required: true };

      if (process.platform === "win32") {
        // Inno Setup stops the running agent in PrepareToInstall, preserves PrintSetuData, and restarts via [Run].
        const child = spawn(installerPath, ["/SP-", "/SILENT", "/CLOSEAPPLICATIONS", "/NORESTART"], {
          detached: true,
          stdio: "ignore",
          windowsHide: false,
        });
        child.unref();
        return sendJson(res, 200, { ok: true, state: "INSTALLING", version: targetVersion, relaunch_required: true, message: "Installer launched. Relaunch the portal after installation completes." });
      }
      return sendJson(res, 200, { ok: true, state: "INSTALLING", dry_run: true, version: targetVersion, relaunch_required: true, message: "Update verified and staged (non-Windows test mode)." });
    }

    if (method === "POST" && path === "/api/agent/restart") {
      const ctx = requireAuth(req);
      assertPermission(ctx, P.SETTINGS_MANAGE, { businessId: ctx.user.business_id });
      appendAuditLog(db, { businessId: ctx.user.business_id, actorUserId: ctx.user.id, action: "AGENT_RESTART_REQUESTED", targetType: "agent", newValue: { version: AGENT_VERSION } });
      if (process.platform === "win32") {
        const vbs = join(REPO_ROOT, "apps/windows-agent/scripts/run-hidden.vbs");
        setTimeout(() => {
          try {
            if (existsSync(vbs)) {
              const child = spawn("wscript.exe", [vbs], { cwd: REPO_ROOT, detached: true, stdio: "ignore" });
              child.unref();
            }
          } finally {
            process.exit(0);
          }
        }, 600);
        return sendJson(res, 200, { ok: true, restarting: true, message: "PrintSetu Agent is restarting…" });
      }
      return sendJson(res, 200, { ok: true, restarting: false, dry_run: true, message: "Restart simulated (non-Windows mode)." });
    }

    // ── 1-Click Cloud QR-se-Print Pairing (loopback OR authenticated SETTINGS_MANAGE owner) ──
    const isLoopbackReq = (r) => {
      const ip = String(r.socket?.remoteAddress || "");
      return ip === "127.0.0.1" || ip === "::1" || ip === "::ffff:127.0.0.1";
    };
    const assertLocalOrSettingsOwner = (r) => {
      if (isLoopbackReq(r)) return;
      const ctx = requireAuth(r);
      assertPermission(ctx, P.SETTINGS_MANAGE, { businessId: ctx.user.business_id });
    };

    if (method === "GET" && path === "/api/cloud/status") {
      if (!cloudController) {
        return sendJson(res, 200, {
          ok: true,
          supported: false,
          configured: false,
          connected: false,
          has_default_cloud: Boolean(defaultCloudConfig?.supabaseUrl && defaultCloudConfig?.anonKey),
          data_dir: dataDir,
        });
      }
      return sendJson(res, 200, { ok: true, supported: true, ...cloudController.getStatus() });
    }

    if (method === "POST" && path === "/api/cloud/pair") {
      assertLocalOrSettingsOwner(req);
      if (!cloudController) {
        throw new AppError("UNSUPPORTED", "Live cloud pairing controller is not attached in this process.", 501);
      }
      const body = await readJsonBody(req);
      const rawCfg = body.config && typeof body.config === "object" ? body.config : {};
      const supabaseUrl = String(rawCfg.supabaseUrl || body.supabaseUrl || defaultCloudConfig?.supabaseUrl || "").trim();
      const anonKey = String(rawCfg.anonKey || body.anonKey || defaultCloudConfig?.anonKey || "").trim();
      const agentKey = String(rawCfg.agentKey || body.agent_key || body.agentKey || "").trim();
      const pollSeconds = Number(rawCfg.pollSeconds || body.pollSeconds || 5);
      if (!agentKey) throw new AppError("INVALID_INPUT", "Please paste your Agent Key (starts with pst_) or upload config.json.", 400);
      try {
        const result = await cloudController.pair({ supabaseUrl, anonKey, agentKey, pollSeconds });
        return sendJson(res, 200, result);
      } catch (err) {
        throw new AppError("PAIR_FAILED", err?.message || "Could not verify Agent Key with cloud.", 400);
      }
    }

    if (method === "POST" && path === "/api/cloud/unpair") {
      assertLocalOrSettingsOwner(req);
      if (!cloudController) {
        throw new AppError("UNSUPPORTED", "Live cloud pairing controller is not attached in this process.", 501);
      }
      return sendJson(res, 200, cloudController.unpair());
    }

    throw new AppError("NOT_FOUND", `Route not found: ${method} ${path}`, 404);
  }

  const server = http.createServer(async (req, res) => {
    try {
      applyCorsHeaders(req, res);
      if (req.method === "OPTIONS") {
        setSecurityHeaders(res);
        res.writeHead(204);
        return res.end();
      }
      const url = new URL(req.url || "/", `http://${req.headers.host || "127.0.0.1"}`);
      if (url.pathname.startsWith("/api/")) {
        return await handleApi(req, res, url);
      }
      if (url.pathname === "/admin" || url.pathname.startsWith("/admin/")) {
        const sub = url.pathname.replace(/^\/admin\/?/, "") || "index.html";
        if (serveStaticFile(res, ADMIN_PORTAL_DIR, sub)) return;
        if (serveStaticFile(res, ADMIN_PORTAL_DIR, "index.html")) return;
      }
      const sub = url.pathname === "/" ? "index.html" : url.pathname.replace(/^\/+/, "");
      if (serveStaticFile(res, CUSTOMER_PORTAL_DIR, sub)) return;
      if (serveStaticFile(res, CUSTOMER_PORTAL_DIR, "index.html")) return;
      sendJson(res, 404, { error: "Not found", code: "NOT_FOUND" });
    } catch (err) {
      sendError(res, err);
    }
  });

  // Periodic background retention cleanup for expired uploaded files
  function cleanupExpiredFiles() {
    const now = new Date().toISOString();
    const expired = db.prepare("SELECT id, storage_key FROM uploaded_files WHERE deleted_at IS NULL AND expires_at IS NOT NULL AND expires_at <= ?").all(now);
    for (const row of expired) {
      const p = join(uploadsDir, row.storage_key);
      if (existsSync(p)) rmSync(p, { force: true });
      db.prepare("UPDATE uploaded_files SET deleted_at = ? WHERE id = ?").run(now, row.id);
    }
    return expired.length;
  }

  return {
    server,
    db,
    printDriver,
    cloudSync,
    dataDir,
    uploadsDir,
    backupDir,
    cleanupExpiredFiles,
    processNextQueuedJob,
    close: () =>
      new Promise((resolveClose) => {
        server.close(() => {
          try { db.close(); } catch { /* ignore */ }
          resolveClose();
        });
      }),
  };
}
