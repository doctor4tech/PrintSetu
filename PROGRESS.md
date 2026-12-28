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
| 10 | Multi-tenant QR-se-Print SaaS (Supabase) | **Implemented (Local tests pass)** | `supabase/migrations/`, `supabase/functions/printsetu-api/`, `apps/windows-agent/src/cloud-agent.js`, `apps/admin-portal/super-admin.html`, Customer Portal `?c=SHORT_CODE` cloud upload mode, `docs/SUPABASE_SETUP.md`. Live Supabase deployment (`db push`, `functions deploy`) and Deno type-checking (`deno` unavailable in VM) **Not run**. |
| 11 | Physical printer tests | **Not run** | Requires Windows PC with attached physical printers. See matrix in `TESTING.md`. |
| 11 | Live payment provider tests | **Not run** | Requires real payment gateway credentials/sandbox (webhook HMAC verified in automated tests). |
| 11 | Live SMS/WhatsApp OTP delivery | **Not run** | Requires configured OTP provider (OTP challenge/verification flow tested locally with dev OTP in dry-run mode). |
| 11 | Code signing (Windows / Android) | **Not run** | Requires production signing certificates/keystore. |
| 11 | Background removal cloud adapter | **Not run** | Optional provider boundary documented in `services/image-processing/README.md`. |

## Automated Test Evidence (`npm run check`)

- `node scripts/check-decoupling.js` — **PASS** (scans `apps`, `packages`, `services`, `database`, `supabase`, `installers`, `.github`; zero Ashiana Attendance coupling).
- `node --test tests/*.test.js` — **24/24 PASS** (0 failed, 0 skipped):
  - `tests/pricing-and-print.test.js` (9 tests)
  - `tests/auth-rbac.test.js` (5 tests — covers §16.7 RBAC acceptance matrix, delegation, separation of duties, HMAC webhooks)
  - `tests/database-audit-backup.test.js` (1 test — migrations, audit hash-chain tamper detection, verified backup/restore roundtrip)
  - `tests/document-and-sync.test.js` (3 tests — magic-byte upload validation, PDF merge/extract/rotate, passport layout, generic ID cards, crash recovery reconciliation)
  - `tests/agent-api-integration.test.js` (1 full end-to-end HTTP test)
  - `tests/installer-packaging.test.js` (1 test — Windows self-contained bundle)
  - `tests/android-packaging.test.js` (1 test — Android Counter APK config & CI)
  - `tests/pwa-tools.test.js` (1 test — image studio, CR80 ID scanner, embedded Print Tools, `SAMEORIGIN` frame safety)
  - `tests/saas-multitenant.test.js` (2 tests — Supabase RLS/quotas/`SKIP LOCKED`/Super Admin isolation + Windows cloud-polling agent mock HTTPS print cycle)

## Known Limitations / Next Phases
- Live Supabase project provisioning (`supabase db push`, `supabase functions deploy printsetu-api --no-verify-jwt`), Deno type-check (`deno check`), live payment gateway integration, and real SMS/WhatsApp OTP delivery remain pending user credentials/accounts.
- `node:sqlite` emits an experimental warning in Node 22.x; evaluate GA status or add an Electron-compatible SQLite adapter for future desktop packaging.
- Physical Windows printer/SumatraPDF execution, physical Android device installation, and production code signing remain pending target hardware/certificates.
