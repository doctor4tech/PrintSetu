# PrintSetu — Progress Log

> Accurate reflection of implemented, verified, pending, and environment-blocked work. Hardware-dependent and provider-dependent checks are explicitly marked **Not run** until actually executed on target hardware/accounts.

**Last updated:** 2026-12-28

## Status Summary

| Phase | Area | Status | Evidence / Notes |
|---|---|---|---|
| 1 | Discovery & extraction report | **Done** | Inspected `erskgaur2008-arch/ashiana-attendance` (read-only). Documented in `docs/DISCOVERY_REPORT.md` and `docs/MIGRATION_PLAN.md`. |
| 2 | Standalone repository & SQLite migrations | **Done & Verified** | `database/migrations/001_initial_schema.sql`, clean PrintSetu assets, `scripts/check-decoupling.js` passes (zero Ashiana coupling). |
| 3 | Shared core packages | **Done & Verified** | `shared-types`, `pricing-engine`, `print-engine`, `authentication`, `document-processing`, `synchronization` — all unit-tested. |
| 4 | Local-first Windows Agent HTTP API & queue worker | **Done (Mock verified)** | `apps/windows-agent/` passes full HTTP end-to-end test (`tests/agent-api-integration.test.js`) with SQLite + `MockPrintDriver`. Physical Windows spooler/SumatraPDF execution **Not run** (Linux dev environment). |
| 5 | Customer Portal PWA | **Done (API-wired)** | `apps/customer-portal/` responsive UI with upload, server estimate, IndexedDB offline queue, tracking, passport calculator, ID card PDF export, OTP-gated loyalty. Served cleanly (`HTTP 200`). |
| 6 | Counter & Admin Portal | **Done (API-wired)** | `apps/admin-portal/` setup wizard, login, live queue, photocopy, orders/billing/payments/invoices, printers, pricing, staff/roles, approvals, inventory, reports/CSV, audit hash-chain verifier, backups, QR & updates. Served cleanly (`HTTP 200`). |
| 7 | Android Counter scaffold (`com.printsetu.counter`) | **Scaffolded** | Standalone Capacitor config, entrypoint, icon, validation workflow. Real APK/AAB compile **Not run** (requires Android SDK / signing keystore). |
| 8 | Optional Cloud API & Postgres schema | **Scaffolded** | `database/cloud/001_cloud_schema.sql` and `services/cloud-api/src/index.js` with idempotent sync and HMAC webhook verification. Live deployment **Not run**. |
| 9 | Windows installer & CI/CD workflows | **Scaffolded** | `installers/windows/PrintSetu-Setup.iss` (separates program files from business data) and `.github/workflows/*.yml`. Windows build **Not run** (requires `windows-latest` / Inno Setup 6). |
| 10 | Physical printer tests | **Not run** | Requires Windows PC with attached physical printers. See matrix in `TESTING.md`. |
| 10 | Live payment provider tests | **Not run** | Requires real payment gateway credentials/sandbox (webhook HMAC verified in automated tests). |
| 10 | Live SMS/WhatsApp OTP delivery | **Not run** | Requires configured OTP provider (OTP challenge/verification flow tested locally with dev OTP in dry-run mode). |
| 10 | Code signing (Windows / Android) | **Not run** | Requires production signing certificates/keystore. |
| 10 | Background removal cloud adapter | **Not run** | Optional provider boundary documented in `services/image-processing/README.md`. |

## Automated Test Evidence (`npm run check`)

- `node scripts/check-decoupling.js` — **PASS** (zero Ashiana Attendance coupling in runtime, SQL, config, or CI files).
- `node --test tests/*.test.js` — **19/19 PASS** (0 failed, 0 skipped):
  - `tests/pricing-and-print.test.js` (9 tests)
  - `tests/auth-rbac.test.js` (5 tests — covers §16.7 RBAC acceptance matrix, delegation, separation of duties, HMAC webhooks)
  - `tests/database-audit-backup.test.js` (1 test — migrations, audit hash-chain tamper detection, verified backup/restore roundtrip)
  - `tests/document-and-sync.test.js` (3 tests — magic-byte upload validation, PDF merge/extract/rotate, passport layout, generic ID cards, crash recovery reconciliation)
  - `tests/agent-api-integration.test.js` (1 full end-to-end HTTP test across setup, staff, RBAC, spoofed total rejection, idempotent uploads, tracking, HMAC webhooks, mock printing, refund approval, OTP loyalty, immediate deactivation revocation, reports/CSV, audit chain, backups, static portals)

## Known Limitations / Next Phases
- `node:sqlite` emits an experimental warning in Node 22.23.5; pin/evaluate GA status or add an Electron-compatible SQLite adapter when packaging the final Electron desktop binary.
- Customer portal currently provides passport layout calculation and server-side ID card PDF export; rich interactive canvas crop/drag UI and client-side PDF merge/split UI can be expanded in the next UI polish phase.
- Browser-based end-to-end Playwright visual QA, Windows Inno Setup compilation, Android APK/AAB builds, and physical printer testing remain pending target environments.
