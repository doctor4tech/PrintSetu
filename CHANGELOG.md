# Changelog

## 0.1.0 — 2026-12-28 (Initial Standalone Extraction & Local-First Foundation)

### Added
- Independent standalone repository structure completely separated from Ashiana Attendance.
- Discovery report (`docs/DISCOVERY_REPORT.md`) and reversible migration plan (`docs/MIGRATION_PLAN.md`).
- Core shared packages: `shared-types`, `pricing-engine`, `print-engine`, `authentication`, `database`, `synchronization`, `document-processing`.
- Versioned SQLite migrations (`database/migrations/`) covering multi-branch organization, 10-role RBAC, printers/telemetry, orders/jobs (10-state lifecycle), immutable pricing snapshots, payments/invoices/refunds/approvals, OTP-gated loyalty, inventory, sync queue, and tamper-evident hash-chained audit logs.
- Independent cloud Postgres migration schema (`database/cloud/`) and relay scaffold (`services/cloud-api/`).
- Local-first Windows PrintSetu Agent HTTP API (`apps/windows-agent/`), background queue worker with mock & Windows print drivers, desktop Electron shell, PowerShell helpers, and Inno Setup installer (`installers/windows/PrintSetu-Setup.iss`).
- Responsive Customer Portal PWA (`apps/customer-portal/`) with QR upload, server pricing estimate, offline queue, guest tracking, passport photo maker, ID card designer, document templates, and PDF utilities.
- RBAC-enforced Counter & Business Admin Portal (`apps/admin-portal/`).
- Standalone Android Counter App Capacitor scaffold (`apps/android-counter/`, `com.printsetu.counter`).
- CI/CD workflows (`.github/workflows/`) and automated decoupling check (`scripts/check-decoupling.js`).
- Comprehensive automated unit and HTTP integration test suite (`tests/`).
