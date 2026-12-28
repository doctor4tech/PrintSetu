# Changelog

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
- Responsive Customer Portal PWA (`apps/customer-portal/`) with QR upload, server pricing estimate, offline queue, guest tracking, passport photo maker, ID card designer, document templates, and PDF utilities.
- RBAC-enforced Counter & Business Admin Portal (`apps/admin-portal/`).
- Standalone Android Counter App (`apps/android-counter/`, `com.printsetu.counter`) with health-checked LAN/cloud connection screen, bundled offline Counter Portal (`API_BASE` + Capacitor CORS/preflight support), launcher icon generation, and CI debug-signed APK build/verification (`apksigner`, `aapt`, SHA-256).
- CI/CD workflows (`.github/workflows/`) and automated decoupling check (`scripts/check-decoupling.js`).
- Comprehensive automated unit and HTTP integration test suite (`tests/`).
