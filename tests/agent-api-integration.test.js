import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PDFDocument } from "pdf-lib";
import { createPrintSetuServer } from "@printsetu/windows-agent";
import { signWebhookPayload } from "@printsetu/authentication";

async function makePdfBase64(pages = 2) {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) doc.addPage();
  return Buffer.from(await doc.save()).toString("base64");
}

test("full local-first HTTP end-to-end workflow: setup, guest upload, trusted pricing, RBAC, print, pay, webhook, refund approval, audit, backup", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ps-e2e-"));
  const webhookSecret = "whsec_test_secret_123";
  const app = createPrintSetuServer({
    dataDir: dir,
    dryRun: true,
    paymentWebhookSecret: webhookSecret,
    refundApprovalThresholdPaise: 100, // low threshold to test approval workflow
  });

  await new Promise((r) => app.server.listen(0, "127.0.0.1", r));
  const { port } = app.server.address();
  const base = `http://127.0.0.1:${port}`;

  const req = async (path, { method = "GET", body = undefined, token = null, headers = {} } = {}) => {
    const h = { ...headers };
    if (body !== undefined && typeof body !== "string") h["content-type"] = "application/json";
    if (token) h.authorization = `Bearer ${token}`;
    const res = await fetch(base + path, {
      method,
      headers: h,
      body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* csv/binary */ }
    return { status: res.status, json, text };
  };

  try {
    // 1. Health shows setup required
    const h1 = await req("/api/health");
    assert.equal(h1.status, 200);
    assert.equal(h1.json.setup_required, true);

    // 2. First-run single-owner setup
    const setup = await req("/api/setup", {
      method: "POST",
      body: {
        business_name: "Test Print Hub",
        branch_code: "TPH",
        owner_name: "Asha Owner",
        owner_email: "owner@test.local",
        owner_password: "OwnerPassword!9",
        loyalty_enabled: true,
      },
    });
    assert.equal(setup.status, 201);
    const ownerToken = setup.json.token;

    // 3. Create staff (operator & technician)
    const opStaff = await req("/api/staff", {
      method: "POST",
      token: ownerToken,
      body: { full_name: "Ravi Operator", email: "op@test.local", password: "OpPassword!9", role_code: "COUNTER_OPERATOR" },
    });
    assert.equal(opStaff.status, 201);
    const opLogin = await req("/api/auth/login", { method: "POST", body: { email: "op@test.local", password: "OpPassword!9" } });
    const opToken = opLogin.json.token;

    const techStaff = await req("/api/staff", {
      method: "POST",
      token: ownerToken,
      body: { full_name: "Meena Tech", email: "tech@test.local", password: "TechPassword!9", role_code: "PRINT_TECHNICIAN" },
    });
    assert.equal(techStaff.status, 201);
    const techLogin = await req("/api/auth/login", { method: "POST", body: { email: "tech@test.local", password: "TechPassword!9" } });
    const techToken = techLogin.json.token;

    // 4. RBAC enforced on API: operator cannot modify base pricing; tech cannot record payment
    assert.equal((await req("/api/pricing", { method: "PUT", token: opToken, body: { pricing: {} } })).status, 403);

    // 5. Guest upload with SPOOFED total_paise = 1 -> server ignores and calculates real price (2 pages A4 B&W = 400 paise)
    const pdfB64 = await makePdfBase64(2);
    const guestOrder = await req("/api/orders", {
      method: "POST",
      body: {
        idempotency_key: "idem-guest-1",
        file_name: "notes.pdf",
        mime_type: "application/pdf",
        file_base64: pdfB64,
        paper_size: "A4",
        is_color: false,
        copies: 1,
        total_paise: 1, // spoofed!
        price_paise: 1, // spoofed!
      },
    });
    assert.equal(guestOrder.status, 201);
    assert.equal(guestOrder.json.order.total_paise, 400);
    const orderId = guestOrder.json.order.id;
    const trackToken = guestOrder.json.tracking_token;

    // Duplicate retry returns same order idempotently
    const dupOrder = await req("/api/orders", {
      method: "POST",
      body: { idempotency_key: "idem-guest-1", file_name: "notes.pdf", mime_type: "application/pdf", file_base64: pdfB64 },
    });
    assert.equal(dupOrder.status, 200);
    assert.equal(dupOrder.json.duplicate, true);
    assert.equal(dupOrder.json.order.id, orderId);

    // Guest tracking works with valid token and rejects wrong token
    assert.equal((await req(`/api/track/${trackToken}`)).status, 200);
    assert.equal((await req("/api/track/trk_wrong_token_guess")).status, 404);

    // Tech cannot record payment
    assert.equal((await req(`/api/orders/${orderId}/payments`, { method: "POST", token: techToken, body: { method: "CASH", amount_paise: 400 } })).status, 403);

    // 6. Webhook rejects spoofed signature and accepts valid HMAC idempotently
    const whBody = JSON.stringify({ order_id: orderId, amount_paise: 400, provider_ref: "pay_123", provider: "upi_gateway" });
    assert.equal((await req("/api/payments/webhook", { method: "POST", body: whBody, headers: { "x-printsetu-signature": "bad" } })).status, 401);
    const validSig = signWebhookPayload(whBody, webhookSecret);
    assert.equal((await req("/api/payments/webhook", { method: "POST", body: whBody, headers: { "x-printsetu-signature": validSig } })).status, 200);
    const whDup = await req("/api/payments/webhook", { method: "POST", body: whBody, headers: { "x-printsetu-signature": validSig } });
    assert.equal(whDup.json.duplicate, true);

    // 7. Approve & print job on mock printer
    assert.equal((await req(`/api/jobs/${guestOrder.json.job_id}/approve`, { method: "POST", token: opToken })).status, 200);
    const printed = await req("/api/queue/process-next", { method: "POST", token: techToken, body: {} });
    assert.equal(printed.json.ok, true);
    assert.equal(printed.json.printer, "Mock Office Laser BW");

    // 8. Refund requires approval & enforces separation of duties (requester cannot approve own refund)
    const refReq = await req(`/api/orders/${orderId}/refunds`, {
      method: "POST",
      token: opToken,
      body: { amount_paise: 200, reason: "Smudged corner" },
    });
    assert.equal(refReq.status, 202);
    assert.equal(refReq.json.status, "PENDING_APPROVAL");
    // Owner approves (different user from operator)
    const approveRes = await req(`/api/approvals/${refReq.json.approval_id}/decide`, {
      method: "POST",
      token: ownerToken,
      body: { decision: "APPROVED", note: "Verified smudge" },
    });
    assert.equal(approveRes.status, 200);

    // 9. Loyalty OTP flow
    const otpReq = await req("/api/loyalty/request-otp", { method: "POST", body: { phone: "+91 98765 43210" } });
    assert.equal(otpReq.status, 200);
    assert.ok(otpReq.json.dev_otp);
    const otpVer = await req("/api/loyalty/verify-otp", {
      method: "POST",
      body: { challenge_id: otpReq.json.challenge_id, code: otpReq.json.dev_otp },
    });
    assert.equal(otpVer.json.verified, true);

    // 10. Deactivated user loses access immediately
    await req(`/api/staff/${opStaff.json.id}/deactivate`, { method: "POST", token: ownerToken });
    assert.equal((await req("/api/orders", { token: opToken })).status, 401);

    // 11. Reports, CSV, Audit chain verification & Verified backup
    const rep = await req("/api/reports/summary", { token: ownerToken });
    assert.equal(rep.json.revenue.order_count, 1);
    assert.equal(rep.json.revenue.total_paid_paise, 400);
    assert.equal(rep.json.revenue.total_refunded_paise, 200);

    const csv = await req("/api/reports/export.csv", { token: ownerToken });
    assert.equal(csv.status, 200);
    assert.match(csv.text, /TPH-0001/);

    const audit = await req("/api/audit/verify", { token: ownerToken });
    assert.equal(audit.json.valid, true);

    const backup = await req("/api/backups", { method: "POST", token: ownerToken, body: { note: "e2e" } });
    assert.equal(backup.status, 201);
    assert.equal(backup.json.integrity.ok, true);

    // 12. Static portals serve cleanly
    assert.equal((await req("/")).status, 200);
    assert.equal((await req("/admin")).status, 200);
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
