import test from "node:test";
import assert from "node:assert/strict";
import { ROLES, PERMISSIONS as P, DEFAULT_ROLE_TEMPLATES } from "@printsetu/shared-types";
import {
  hashPassword,
  verifyPassword,
  resolveEffectivePermissions,
  hasPermission,
  assertDelegationAllowed,
  assertSeparationOfDuties,
  signWebhookPayload,
  verifyWebhookSignature,
} from "@printsetu/authentication";

function makeCtx(roleCode, { businessId = "biz-1", branchId = null, isActive = true } = {}) {
  const assignments = [{ role_code: roleCode, branch_id: branchId }];
  return {
    user: { id: `u-${roleCode}`, business_id: businessId, is_active: isActive },
    assignments,
    effectivePermissions: resolveEffectivePermissions({ assignments }),
  };
}

test("password hashing uses random salted scrypt and verifies accurately", () => {
  const h1 = hashPassword("StrongPass#2026");
  const h2 = hashPassword("StrongPass#2026");
  assert.notEqual(h1, h2);
  assert.equal(verifyPassword("StrongPass#2026", h1), true);
  assert.equal(verifyPassword("WrongPass#2026", h1), false);
});

test("RBAC matrix covers all required §16.7 acceptance checks", () => {
  const owner = makeCtx(ROLES.BUSINESS_OWNER);
  const manager = makeCtx(ROLES.BUSINESS_MANAGER);
  const operator = makeCtx(ROLES.COUNTER_OPERATOR);
  const tech = makeCtx(ROLES.PRINT_TECHNICIAN);
  const accountant = makeCtx(ROLES.ACCOUNTANT);
  const branchMgr = makeCtx(ROLES.BRANCH_MANAGER, { branchId: "br-A" });
  const support = makeCtx(ROLES.PLATFORM_SUPPORT);
  const deactivated = makeCtx(ROLES.BUSINESS_OWNER, { isActive: false });

  // Single-owner shop can run all business duties
  assert.equal(hasPermission(owner, P.ORDERS_CREATE, { businessId: "biz-1" }), true);
  assert.equal(hasPermission(owner, P.PRINTING_EXECUTE, { businessId: "biz-1" }), true);
  assert.equal(hasPermission(owner, P.PRICING_MODIFY, { businessId: "biz-1" }), true);
  assert.equal(hasPermission(owner, P.OWNERSHIP_TRANSFER, { businessId: "biz-1" }), true);
  // Owner cannot access another business
  assert.equal(hasPermission(owner, P.ORDERS_VIEW, { businessId: "biz-2" }), false);
  // Counter operator cannot change base pricing
  assert.equal(hasPermission(operator, P.PRICING_MODIFY), false);
  // Print technician cannot record or approve payments/refunds
  assert.equal(hasPermission(tech, P.PAYMENTS_RECORD), false);
  assert.equal(hasPermission(tech, P.REFUNDS_APPROVE), false);
  // Accountant cannot control printers
  assert.equal(hasPermission(accountant, P.PRINTERS_MANAGE), false);
  assert.equal(hasPermission(accountant, P.PRINTING_EXECUTE), false);
  // Branch manager scoped strictly to assigned branch
  assert.equal(hasPermission(branchMgr, P.ORDERS_VIEW, { businessId: "biz-1", branchId: "br-A" }), true);
  assert.equal(hasPermission(branchMgr, P.ORDERS_VIEW, { businessId: "biz-1", branchId: "br-B" }), false);
  // Manager cannot transfer ownership or delete business
  assert.equal(hasPermission(manager, P.OWNERSHIP_TRANSFER), false);
  assert.equal(hasPermission(manager, P.BUSINESS_DELETE), false);
  // Platform support has zero default access to customer files, finances, or pricing
  assert.equal(hasPermission(support, P.FILES_VIEW), false);
  assert.equal(hasPermission(support, P.REPORTS_FINANCIAL_VIEW), false);
  assert.equal(hasPermission(support, P.PRICING_MODIFY), false);
  assert.equal(hasPermission(support, P.SUPPORT_DIAGNOSTICS), true);
  // Deactivated user loses access immediately
  assert.equal(hasPermission(deactivated, P.ORDERS_VIEW, { businessId: "biz-1" }), false);
});

test("privilege escalation & separation of duties are strictly enforced", () => {
  const operator = makeCtx(ROLES.COUNTER_OPERATOR);
  assert.throws(() => assertDelegationAllowed(operator, [P.PRICING_MODIFY]));
  assert.throws(() => assertDelegationAllowed(operator, [P.OWNERSHIP_TRANSFER]));
  assert.throws(() => assertSeparationOfDuties("u1", "u1", "REFUND"));
  assert.doesNotThrow(() => assertSeparationOfDuties("u1", "u2", "REFUND"));
});

test("expiring grants and individual DENY overrides are respected", () => {
  const past = new Date(Date.now() - 60000).toISOString();
  const perms = resolveEffectivePermissions({
    assignments: [
      { role_code: ROLES.COUNTER_OPERATOR, branch_id: null, expires_at: null },
      { role_code: ROLES.ACCOUNTANT, branch_id: null, expires_at: past },
    ],
    overrides: [{ permission_key: P.ORDERS_CANCEL, effect: "DENY", branch_id: null, expires_at: null }],
  });
  assert.equal(perms.has(P.REFUNDS_APPROVE), false); // expired role
  assert.equal(perms.has(P.ORDERS_CANCEL), false); // explicit DENY override
});

test("webhook HMAC signature verification rejects spoofed payloads", () => {
  const payload = JSON.stringify({ order_id: "o1", amount_paise: 1000, provider_ref: "ref_1" });
  const sig = signWebhookPayload(payload, "my-secret");
  assert.equal(verifyWebhookSignature(payload, sig, "my-secret"), true);
  assert.equal(verifyWebhookSignature(payload, sig, "wrong-secret"), false);
  assert.equal(verifyWebhookSignature(payload + " ", sig, "my-secret"), false);
});
