export const ORDER_STATES = Object.freeze([
  "UPLOADED",
  "PROCESSING",
  "AWAITING_PAYMENT",
  "PAYMENT_CONFIRMED",
  "QUEUED",
  "PRINTING",
  "COMPLETED",
  "FAILED",
  "CANCELLED",
  "COLLECTED",
]);

export const INTERNAL_JOB_STATES = Object.freeze([
  ...ORDER_STATES,
  "RECONCILE_REQUIRED",
]);

export const ALLOWED_ORDER_TRANSITIONS = Object.freeze({
  UPLOADED: new Set(["PROCESSING", "AWAITING_PAYMENT", "QUEUED", "CANCELLED", "FAILED"]),
  PROCESSING: new Set(["AWAITING_PAYMENT", "PAYMENT_CONFIRMED", "QUEUED", "CANCELLED", "FAILED"]),
  AWAITING_PAYMENT: new Set(["PAYMENT_CONFIRMED", "QUEUED", "CANCELLED", "FAILED"]),
  PAYMENT_CONFIRMED: new Set(["QUEUED", "PRINTING", "CANCELLED", "FAILED"]),
  QUEUED: new Set(["PRINTING", "CANCELLED", "FAILED"]),
  PRINTING: new Set(["COMPLETED", "FAILED", "RECONCILE_REQUIRED"]),
  RECONCILE_REQUIRED: new Set(["COMPLETED", "FAILED", "QUEUED"]),
  FAILED: new Set(["QUEUED", "CANCELLED"]),
  COMPLETED: new Set(["COLLECTED"]),
  CANCELLED: new Set([]),
  COLLECTED: new Set([]),
});

export function canTransitionOrderState(from, to) {
  const allowed = ALLOWED_ORDER_TRANSITIONS[from];
  return Boolean(allowed && allowed.has(to));
}

export const PAYMENT_STATES = Object.freeze([
  "UNPAID",
  "PARTIALLY_PAID",
  "PAID",
  "PARTIALLY_REFUNDED",
  "REFUNDED",
]);

export const PAYMENT_METHODS = Object.freeze(["CASH", "UPI", "ONLINE", "LOYALTY"]);

export const SOURCE_TYPES = Object.freeze([
  "CUSTOMER_UPLOAD",
  "COUNTER_ORDER",
  "COUNTER_PHOTOCOPY",
  "PASSPORT_PHOTO",
  "ID_CARD",
  "PDF_UTILITY",
]);

export const PAPER_SIZES = Object.freeze(["A4", "A3", "A5", "LEGAL", "LETTER", "4X6", "5X7", "CUSTOM"]);
export const SCALING_MODES = Object.freeze(["actual", "fit", "shrink", "custom"]);
export const ORIENTATIONS = Object.freeze(["portrait", "landscape"]);

export const PRINTER_STATES = Object.freeze([
  "READY",
  "PRINTING",
  "WARNING",
  "PAUSED",
  "OFFLINE",
  "ERROR",
  "UNKNOWN",
]);

export const CONNECTIVITY_MODES = Object.freeze(["local", "hybrid", "cloud"]);

export const ROLES = Object.freeze({
  BUSINESS_OWNER: "BUSINESS_OWNER",
  BUSINESS_MANAGER: "BUSINESS_MANAGER",
  COUNTER_OPERATOR: "COUNTER_OPERATOR",
  PRINT_TECHNICIAN: "PRINT_TECHNICIAN",
  ACCOUNTANT: "ACCOUNTANT",
  BRANCH_MANAGER: "BRANCH_MANAGER",
  INVENTORY_MANAGER: "INVENTORY_MANAGER",
  CUSTOMER: "CUSTOMER",
  PLATFORM_ADMIN: "PLATFORM_ADMIN",
  PLATFORM_SUPPORT: "PLATFORM_SUPPORT",
});

export const PERMISSIONS = Object.freeze({
  ORDERS_CREATE: "orders.create",
  ORDERS_VIEW: "orders.view",
  ORDERS_VIEW_OWN: "orders.view_own",
  ORDERS_APPROVE: "orders.approve",
  ORDERS_CANCEL: "orders.cancel",
  FILES_VIEW: "files.view",
  PRINTING_EXECUTE: "printing.execute",
  PRINTING_RETRY: "printing.retry",
  PRINTING_RECONCILE: "printing.reconcile",
  PRINTERS_VIEW: "printers.view",
  PRINTERS_MANAGE: "printers.manage",
  PRICING_VIEW: "pricing.view",
  PRICING_MODIFY: "pricing.modify",
  DISCOUNTS_APPLY: "discounts.apply",
  DISCOUNTS_OVERRIDE: "discounts.override",
  PAYMENTS_RECORD: "payments.record",
  PAYMENTS_RECONCILE: "payments.reconcile",
  PAYMENTS_ADJUST: "payments.adjust",
  REFUNDS_REQUEST: "refunds.request",
  REFUNDS_APPROVE: "refunds.approve",
  REPORTS_OPS_VIEW: "reports.ops.view",
  REPORTS_FINANCIAL_VIEW: "reports.financial.view",
  STAFF_MANAGE: "staff.manage",
  ROLES_MANAGE: "roles.manage",
  BRANCHES_MANAGE: "branches.manage",
  INVENTORY_MANAGE: "inventory.manage",
  LOYALTY_MANAGE: "loyalty.manage",
  SETTINGS_MANAGE: "settings.manage",
  SETTINGS_SECURITY_MANAGE: "settings.security.manage",
  AUDIT_VIEW: "audit.view",
  BACKUP_CREATE: "backup.create",
  BACKUP_RESTORE: "backup.restore",
  OWNERSHIP_TRANSFER: "ownership.transfer",
  BUSINESS_DELETE: "business.delete",
  PLATFORM_MANAGE: "platform.manage",
  SUPPORT_DIAGNOSTICS: "support.diagnostics",
  DEVICES_MANAGE: "devices.manage",
  UPDATES_MANAGE: "updates.manage",
  APPROVALS_DECIDE: "approvals.decide",
});

export const ALL_PERMISSIONS = Object.freeze(Object.values(PERMISSIONS));

const P = PERMISSIONS;

export const DEFAULT_ROLE_TEMPLATES = Object.freeze({
  [ROLES.BUSINESS_OWNER]: ALL_PERMISSIONS.filter(
    (p) => p !== P.PLATFORM_MANAGE && p !== P.SUPPORT_DIAGNOSTICS && p !== P.ORDERS_VIEW_OWN,
  ),
  [ROLES.BUSINESS_MANAGER]: [
    P.ORDERS_CREATE, P.ORDERS_VIEW, P.ORDERS_APPROVE, P.ORDERS_CANCEL, P.FILES_VIEW,
    P.PRINTING_EXECUTE, P.PRINTING_RETRY, P.PRINTING_RECONCILE,
    P.PRINTERS_VIEW, P.PRINTERS_MANAGE,
    P.PRICING_VIEW, P.DISCOUNTS_APPLY,
    P.PAYMENTS_RECORD, P.REFUNDS_REQUEST,
    P.REPORTS_OPS_VIEW, P.REPORTS_FINANCIAL_VIEW,
    P.STAFF_MANAGE, P.INVENTORY_MANAGE, P.LOYALTY_MANAGE,
    P.SETTINGS_MANAGE, P.AUDIT_VIEW, P.BACKUP_CREATE, P.DEVICES_MANAGE,
  ],
  [ROLES.COUNTER_OPERATOR]: [
    P.ORDERS_CREATE, P.ORDERS_VIEW, P.ORDERS_APPROVE, P.ORDERS_CANCEL, P.FILES_VIEW,
    P.PRINTERS_VIEW, P.PRICING_VIEW, P.DISCOUNTS_APPLY,
    P.PAYMENTS_RECORD, P.REFUNDS_REQUEST, P.REPORTS_OPS_VIEW,
  ],
  [ROLES.PRINT_TECHNICIAN]: [
    P.ORDERS_VIEW, P.FILES_VIEW,
    P.PRINTING_EXECUTE, P.PRINTING_RETRY, P.PRINTING_RECONCILE,
    P.PRINTERS_VIEW, P.PRINTERS_MANAGE, P.REPORTS_OPS_VIEW,
  ],
  [ROLES.ACCOUNTANT]: [
    P.ORDERS_VIEW, P.PRICING_VIEW,
    P.PAYMENTS_RECORD, P.PAYMENTS_RECONCILE, P.PAYMENTS_ADJUST,
    P.REFUNDS_REQUEST, P.REFUNDS_APPROVE,
    P.REPORTS_FINANCIAL_VIEW, P.REPORTS_OPS_VIEW, P.AUDIT_VIEW,
  ],
  [ROLES.BRANCH_MANAGER]: [
    P.ORDERS_CREATE, P.ORDERS_VIEW, P.ORDERS_APPROVE, P.ORDERS_CANCEL, P.FILES_VIEW,
    P.PRINTING_EXECUTE, P.PRINTING_RETRY, P.PRINTING_RECONCILE,
    P.PRINTERS_VIEW, P.PRINTERS_MANAGE,
    P.PRICING_VIEW, P.DISCOUNTS_APPLY,
    P.PAYMENTS_RECORD, P.REFUNDS_REQUEST,
    P.REPORTS_OPS_VIEW, P.REPORTS_FINANCIAL_VIEW,
    P.STAFF_MANAGE, P.INVENTORY_MANAGE, P.DEVICES_MANAGE,
  ],
  [ROLES.INVENTORY_MANAGER]: [
    P.INVENTORY_MANAGE, P.PRINTERS_VIEW, P.REPORTS_OPS_VIEW,
  ],
  [ROLES.CUSTOMER]: [
    P.ORDERS_CREATE, P.ORDERS_VIEW_OWN, P.PRICING_VIEW,
  ],
  [ROLES.PLATFORM_ADMIN]: [
    P.PLATFORM_MANAGE, P.SUPPORT_DIAGNOSTICS, P.UPDATES_MANAGE, P.AUDIT_VIEW,
  ],
  [ROLES.PLATFORM_SUPPORT]: [
    P.SUPPORT_DIAGNOSTICS,
  ],
});

export const SUPPORTED_UPLOAD_MIME_TYPES = Object.freeze({
  "application/pdf": ".pdf",
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
  "text/plain": ".txt",
  "application/msword": ".doc",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
  "application/vnd.ms-powerpoint": ".ppt",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": ".pptx",
});

export const EXTRA_SERVICE_UNITS = Object.freeze(["ORDER", "COPY", "PAGE"]);

export class AppError extends Error {
  constructor(code, message, status = 400, details = undefined) {
    super(message);
    this.name = "AppError";
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export function normalizeIndianPhone(raw) {
  const digits = String(raw || "").replace(/\D/g, "");
  if (digits.length === 12 && digits.startsWith("91")) return digits.slice(2);
  if (digits.length >= 7 && digits.length <= 15) return digits;
  return "";
}

export function parsePageRange(rangeStr, totalPages) {
  const raw = String(rangeStr || "").trim();
  if (!raw || raw.toLowerCase() === "all") {
    return Array.from({ length: totalPages }, (_, i) => i + 1);
  }
  const pages = new Set();
  for (const part of raw.split(",")) {
    const token = part.trim();
    if (!token) continue;
    const match = token.match(/^(\d+)(?:\s*-\s*(\d+))?$/);
    if (!match) throw new AppError("INVALID_PAGE_RANGE", `Invalid page range segment: "${token}".`, 400);
    const start = Number(match[1]);
    const end = match[2] ? Number(match[2]) : start;
    if (start < 1 || end < start || end > totalPages) {
      throw new AppError("INVALID_PAGE_RANGE", `Page range "${token}" is out of bounds (1-${totalPages}).`, 400);
    }
    for (let p = start; p <= end; p++) pages.add(p);
  }
  if (pages.size === 0) throw new AppError("INVALID_PAGE_RANGE", "Page range produced zero pages.", 400);
  return [...pages].sort((a, b) => a - b);
}
