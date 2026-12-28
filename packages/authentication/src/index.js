import { randomBytes, scryptSync, timingSafeEqual, createHash, createHmac } from "node:crypto";
import { AppError, DEFAULT_ROLE_TEMPLATES, ROLES } from "@printsetu/shared-types";

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const KEY_LEN = 64;

export function hashPassword(password) {
  const pw = String(password || "");
  if (pw.length < 8) {
    throw new AppError("WEAK_PASSWORD", "Password must be at least 8 characters long.", 400);
  }
  const salt = randomBytes(16).toString("hex");
  const derived = scryptSync(pw, salt, KEY_LEN, { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P }).toString("hex");
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt}$${derived}`;
}

export function verifyPassword(password, storedHash) {
  if (!storedHash || typeof storedHash !== "string") return false;
  const parts = storedHash.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;
  const [, nStr, rStr, pStr, salt, expectedHex] = parts;
  try {
    const derived = scryptSync(String(password || ""), salt, KEY_LEN, {
      N: Number(nStr),
      r: Number(rStr),
      p: Number(pStr),
    });
    const expected = Buffer.from(expectedHex, "hex");
    if (derived.length !== expected.length) return false;
    return timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

export function generateOpaqueToken(prefix = "pst_") {
  const raw = prefix + randomBytes(32).toString("base64url");
  return { token: raw, hash: hashToken(raw) };
}

export function hashToken(token) {
  return createHash("sha256").update(String(token || "")).digest("hex");
}

export function generateOtpCode() {
  const buf = randomBytes(4).readUInt32BE(0) % 1000000;
  return String(buf).padStart(6, "0");
}

export function signWebhookPayload(payloadString, secret) {
  return createHmac("sha256", String(secret)).update(String(payloadString)).digest("hex");
}

export function verifyWebhookSignature(payloadString, signatureHeader, secret) {
  if (!secret || !signatureHeader) return false;
  const expected = signWebhookPayload(payloadString, secret);
  const a = Buffer.from(String(expected), "hex");
  const b = Buffer.from(String(signatureHeader).replace(/^sha256=/i, "").trim(), "hex");
  if (a.length === 0 || a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/**
 * Computes effective permissions for a user context given role assignments,
 * custom role permissions, and individual allow/deny overrides.
 * Filters out expired assignments/overrides automatically.
 */
export function resolveEffectivePermissions({
  assignments = [],
  customRolePermissions = new Map(),
  overrides = [],
  nowIso = new Date().toISOString(),
  targetBranchId = null,
}) {
  const now = Date.parse(nowIso);
  const perms = new Set();

  for (const a of assignments) {
    if (a.expires_at && Date.parse(a.expires_at) <= now) continue;
    // Branch scoping: global assignment (branch_id == null) applies everywhere;
    // branch-scoped assignment applies only to that branch.
    if (targetBranchId && a.branch_id && a.branch_id !== targetBranchId) continue;

    const template = customRolePermissions.get(a.role_code) || DEFAULT_ROLE_TEMPLATES[a.role_code] || [];
    for (const p of template) perms.add(p);
  }

  for (const ov of overrides) {
    if (ov.expires_at && Date.parse(ov.expires_at) <= now) continue;
    if (targetBranchId && ov.branch_id && ov.branch_id !== targetBranchId) continue;
    if (ov.effect === "ALLOW") perms.add(ov.permission_key);
    else if (ov.effect === "DENY") perms.delete(ov.permission_key);
  }

  return perms;
}

export function hasPermission(authCtx, permissionKey, { businessId = null, branchId = null } = {}) {
  if (!authCtx || !authCtx.user || authCtx.user.is_active === false || authCtx.user.is_active === 0) {
    return false;
  }
  const roleCodes = (authCtx.assignments || []).map((a) => a.role_code);
  const isPlatform = roleCodes.includes(ROLES.PLATFORM_ADMIN) || roleCodes.includes(ROLES.PLATFORM_SUPPORT);

  if (businessId && !isPlatform && authCtx.user.business_id !== businessId) {
    return false;
  }

  if (branchId && !isPlatform) {
    const hasGlobal = (authCtx.assignments || []).some(
      (a) => !a.branch_id && (!a.expires_at || Date.parse(a.expires_at) > Date.now()),
    );
    const hasBranch = (authCtx.assignments || []).some(
      (a) => a.branch_id === branchId && (!a.expires_at || Date.parse(a.expires_at) > Date.now()),
    );
    if (!hasGlobal && !hasBranch) return false;
  }

  const perms = authCtx.effectivePermissions || new Set();
  return perms.has(permissionKey);
}

export function assertPermission(authCtx, permissionKey, scope = {}) {
  if (!authCtx || !authCtx.user) {
    throw new AppError("UNAUTHENTICATED", "Authentication required.", 401);
  }
  if (authCtx.user.is_active === false || authCtx.user.is_active === 0) {
    throw new AppError("ACCOUNT_DEACTIVATED", "Account has been deactivated.", 403);
  }
  if (!hasPermission(authCtx, permissionKey, scope)) {
    throw new AppError("FORBIDDEN", `Missing required permission: ${permissionKey}.`, 403);
  }
}

/**
 * Prevents privilege escalation: actor cannot assign a role or permission they do not hold themselves.
 */
export function assertDelegationAllowed(actorAuth, permissionsToGrant = []) {
  const actorPerms = actorAuth?.effectivePermissions || new Set();
  const isOwner = (actorAuth?.assignments || []).some((a) => a.role_code === ROLES.BUSINESS_OWNER && !a.expires_at);
  for (const p of permissionsToGrant) {
    if (!actorPerms.has(p) && !isOwner) {
      throw new AppError("PRIVILEGE_ESCALATION_DENIED", `Cannot grant permission "${p}" beyond your own authority.`, 403);
    }
    if ((p === "platform.manage" || p === "support.diagnostics") && !actorPerms.has(p)) {
      throw new AppError("PRIVILEGE_ESCALATION_DENIED", `Cannot grant platform permission "${p}".`, 403);
    }
  }
}

export function assertSeparationOfDuties(requesterUserId, approverUserId, operation) {
  if (requesterUserId && approverUserId && requesterUserId === approverUserId) {
    throw new AppError(
      "SEPARATION_OF_DUTIES",
      `Operation "${operation}" requires approval by a different authorised user.`,
      403,
    );
  }
}
