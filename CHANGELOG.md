# Changelog

## 0.2.0-dev — 2026-12-28 (Multi-Tenant QR-se-Print SaaS on Supabase)

### Added
- Dedicated standalone Supabase multi-tenant schema (`supabase/migrations/20261228000100_printsetu_saas_core.sql`, `20261228000200_printsetu_seed_plans.sql`) with strict RLS + `REVOKE ALL`, isolated `ps_platform_admins` table, seeded `trial`/`starter`/`pro`/`enterprise` plans, private `printsetu-files` bucket, SHA-256 hashed agent keys & tracking tokens, atomic monthly quota consume/refund RPCs, and `SKIP LOCKED` print job claiming.
- Supabase Edge Function `supabase/functions/printsetu-api` covering public customer QR upload over 4G/5G (`shop-info`, `estimate-price`, `create-upload`, `finalize-upload`, `track-status`, `submit-rating`), outbound Windows Agent polling (`agent-poll`, `agent-report`), shop owner/staff portal, isolated Super Admin SaaS console, and HMAC-SHA256 subscription payment webhooks.
- Windows Agent outbound HTTPS cloud-polling mode (`apps/windows-agent/src/cloud-agent.js`, `config.example.json`, `cli.js` integration) keeping the local SQLite server as offline fallback.
- Customer Portal (`apps/customer-portal/index.html`) direct Supabase QR-se-Print upload flow (`?c=SHORT_CODE`, `cloud-config.example.js`, signed bucket PUT upload, cloud price estimates, tracking & ratings) plus `sw.js` cache bump (`v5`).
- Super Admin & Shop SaaS Console (`apps/admin-portal/super-admin.html`) linked from Admin Portal, Customer Portal, and Downloads Hub.
- Setup guide (`docs/SUPABASE_SETUP.md`), decoupling check updated to scan `supabase/`, and automated SaaS test suite (`tests/saas-multitenant.test.js`).

### Not Run / Pending Live Environment
- Live Supabase deployment (`supabase db push`, `supabase functions deploy printsetu-api --no-verify-jwt`), Deno type-checking (`deno` CLI absent in dev VM), live payment provider integration, SMS/WhatsApp OTP delivery, physical Windows printing, and physical Android device testing.

## 0.1.0 — 2026-12-28 (Initial Standalone Extraction & Local-First Foundation)

### Added
- Independent standalone repository structure completely separated from Ashiana Attendance.
- Discovery report (`docs/DISCOVERY_REPORT.md`) and reversible migration plan (`docs/MIGRATION_PLAN.md`).
- Core shared packages: `shared-types`, `pricing-engine`, `print-engine`, `authentication`, `database`, `synchronization`, `document-processing`.
- Versioned SQLite migrations (`database/migrations/`) covering multi-branch organization, 10-role RBAC, printers/telemetry, orders/jobs (10-state lifecycle), immutable pricing snapshots, payments/invoices/refunds/approvals, OTP-gated loyalty, inventory, sync queue, and tamper-evident hash-chained audit logs.
- Independent cloud Postgres migration schema (`database/cloud/`) and relay scaffold (`services/cloud-api/`).
- Local-first Windows PrintSetu Agent HTTP API (`apps/windows-agent/`), background queue worker with mock & Windows print drivers, desktop Electron shell, PowerShell helpers, and self-contained Inno Setup installer (`installers/windows/PrintSetu-Setup.iss`) bundling SHA-256-verified Node.js 22 LTS, portable SumatraPDF 3.6.1, and symlink-free production `node_modules` (`pdf-lib` + `@printsetu/*`).
- Fixed Windows `start-agent.bat` / `run-hidden.vbs` root resolution and aligned log/data directory to `%LOCALAPPDATA%\PrintSetuData`.
- Fixed `DEFAULT_MIGRATIONS_DIR` resolution in `packages/database` for bundled `node_modules/@printsetu/database` installations.
- Responsive Customer Portal PWA (`apps/customer-portal/`) with mobile-wrapped tabs, auto PDF page-count & thumbnail preview (`pdf-lib` + `pdf.js`), in-app Agent URL connector, interactive Passport Photo Maker (`tools-passport.js`), live ID Card preview with photo embed, PDF Utilities (`tools-pdf.js`), generic Document Templates (`tools-templates.js`), server pricing estimate, tracking, and OTP-gated loyalty.
- RBAC-enforced Counter & Business Admin Portal (`apps/admin-portal/`) with disconnected-agent Connect screen when no backend API is reachable.
- Standalone Android Counter App (`apps/android-counter/`, `com.printsetu.counter`) with health-checked LAN/cloud connection screen, bundled offline Counter Portal (`API_BASE` + Capacitor CORS/preflight support), launcher icon generation, and CI debug-signed APK build/verification (`apksigner`, `aapt`, SHA-256).
- CI/CD workflows (`.github/workflows/`) and automated decoupling check (`scripts/check-decoupling.js`).
- Comprehensive automated unit and HTTP integration test suite (`tests/`).
