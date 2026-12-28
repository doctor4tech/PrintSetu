# PrintSetu — Testing & Verification Guide

## 1. Automated Test Suite

Run all automated checks:

```bash
npm run check
```

Or run targeted suites:

```bash
npm run check:decoupling
node --test tests/pricing-and-print.test.js
node --test tests/auth-rbac.test.js
node --test tests/database-audit-backup.test.js
node --test tests/document-and-sync.test.js
node --test tests/agent-api-integration.test.js
```

### Automated Scenarios Covered
- Pricing: A4/A3/Legal/Letter/custom, B&W vs colour, duplex vs simplex, photocopy, photo, ID card, scan, extra services (`ORDER`/`COPY`/`PAGE`), minimum order, bulk/manual discounts, tax, server-derived PDF page count, immutable pricing snapshot, ignoring spoofed client totals.
- Print engine: capability compatibility checks, fail-closed balancing (`READY`/`PRINTING` only, excludes `WARNING`/`ERROR`/`OFFLINE`/`UNKNOWN` and missing telemetry), priority + workload tie-breaking, honest `null` supply telemetry, SumatraPDF flag generation (copies, duplex, color, paper, orientation, page range, scaling, collate).
- RBAC acceptance tests (§16.7):
  - Customer cannot view another customer's order or files.
  - Counter operator cannot change base pricing without permission.
  - Print technician cannot approve/record payments.
  - Accountant cannot manage printers without permission.
  - Branch manager cannot access another branch.
  - Business manager cannot transfer ownership.
  - Platform support has no default access to private customer files.
  - Deactivated user loses access immediately.
  - Users cannot elevate their own permissions or exceed delegation authority.
  - Financial adjustments and refunds are auditable and enforce separation of duties.
  - Single-owner small-shop mode operates with one account.
  - API endpoints enforce identical permissions to the UI.
- Database, Audit & Backup: migrations from scratch, foreign key enforcement, audit hash-chain tamper detection, backup creation with SHA-256 manifest, integrity check, and restore roundtrip verification.
- Offline Queue, Sync & Payments: idempotent duplicate order creation, crash recovery flagging `PRINTING` jobs as `RECONCILE_REQUIRED`, exponential backoff, HMAC webhook verification, duplicate webhook rejection, loyalty OTP ownership gate and idempotent redemption.
- Document processing: magic-byte validation, executable rejection, PDF merge/split/rotate/extract, passport photo sheet layout calculations, generic ID card template PDF generation.

## 2. Physical Printer Test Matrix (Manual — Windows Required)

| Test Case | Hardware / Driver | Status |
|---|---|---|
| Printer discovery (`Get-Printer`) | Real USB/network Windows printer | **Not run** (Linux dev environment) |
| Silent PDF print via SumatraPDF (B&W, A4, 1 copy) | Real printer | **Not run** |
| Color + duplex + page range + landscape + custom scale | Duplex color printer | **Not run** |
| A3 / Legal paper size routing & incompatibility block | Multi-tray printer | **Not run** |
| Printer disconnect / reconnect recovery | Physical USB unplug | **Not run** |
| Paper-out / paper-jam / low-toner WMI telemetry | Printer reporting WMI error codes | **Not run** |
| Office `.docx`/`.pptx` COM automation print | Windows PC with MS Office | **Not run** |
| Inno Setup installer fresh install, upgrade (data preserved), uninstall | Windows 10/11 PC | **Not run** |

## 3. External Provider Test Matrix (Manual — Credentials Required)

| Test Case | Provider | Status |
|---|---|---|
| Online payment order creation & live webhook | Payment gateway sandbox | **Not run** |
| SMS/WhatsApp OTP delivery for loyalty | OTP provider | **Not run** |
| Remote background removal API & outage fallback | Cloudflare / Replicate | **Not run** |
| Android APK/AAB compile & device install (`com.printsetu.counter`) | Android SDK + device | **Not run** |
| Optional cloud relay sync & multi-branch backup | Dedicated PrintSetu cloud project | **Not run** |
