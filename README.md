# PrintSetu

Standalone, local-first smart printing, photocopy, and document-services platform for print shops, photocopy centres, cybercafés, institutions, and commercial document businesses.

Completely independent from Ashiana Attendance — zero shared runtime, database, authentication, branding, or secrets.

## Live Links

- **Product Website (Features, Plans & Install Guide):** https://doctor4tech.github.io/PrintSetu/site/
- **Official Downloads (Shop & Admin Windows/Android):** https://doctor4tech.github.io/PrintSetu/downloads.html
- **Shop Owner Portal:** https://doctor4tech.github.io/PrintSetu/admin/shop.html
- **Super Admin Console:** https://doctor4tech.github.io/PrintSetu/admin/super-admin.html
- **Customer QR Portal:** https://doctor4tech.github.io/PrintSetu/

## Architecture at a glance

- **Local-first hub (`apps/windows-agent/`)**: Node.js 22+ agent + secured local HTTP API + SQLite database (`node:sqlite`), Windows printer discovery & SumatraPDF/PowerShell execution, mock printer mode for CI/development, Electron desktop tray shell.
- **Customer Portal PWA (`apps/customer-portal/`)**: Mobile-first QR upload portal with server-calculated pricing, offline retry queue, live order tracking, Passport Photo Maker, ID Card Designer, Document Templates, and PDF utilities.
- **Counter & Business Admin Portal (`apps/admin-portal/`)**: RBAC-enforced dashboard for live queue, photocopy mode, printer health/alerts, billing/payments/invoices/refunds, pricing, staff/roles/branches, inventory, loyalty, reports (CSV export), tamper-evident audit logs, backup/restore, and updates.
- **Android Counter App (`apps/android-counter/`)**: Standalone Capacitor shell (`com.printsetu.counter`) communicating with the authenticated PrintSetu API (no direct USB printing assumptions).
- **Optional Cloud Relay (`services/cloud-api/`, `database/cloud/`)**: Independent cloud schema & relay skeleton for remote uploads, sync, and multi-branch backup. Local operations work fully offline without cloud configuration.

## Core reusable packages

| Package | Responsibility |
|---|---|
| `packages/shared-types` | Order state machine, 10 roles, 20+ granular permissions, print/printer/payment/error constants |
| `packages/pricing-engine` | Trusted pricing engine (paper size, B&W/colour, duplex, extra services, discounts, tax, immutable snapshots) |
| `packages/print-engine` | Capability validation, fail-closed load balancing, telemetry normalizer, SumatraPDF/mock drivers |
| `packages/authentication` | `scrypt` password hashing, hashed sessions/guest tokens/device keys, RBAC & approval workflow enforcement |
| `packages/database` | SQLite local database, versioned migrations, tamper-evident hash-chained audit logs, backup & restore |
| `packages/synchronization` | Offline queue, idempotency, exponential backoff, interrupted-job reconciliation |
| `packages/document-processing` | File validation, magic bytes, `pdf-lib` merge/split/rotate/extract, passport layouts, generic ID cards |

## Prerequisites

- **Node.js >= 22.5.0** (uses built-in `node:sqlite`)
- **npm >= 10**
- On Windows physical print PCs: **SumatraPDF** (bundled by installer), optional Microsoft Office for `.doc`/`.docx`/`.ppt`/`.pptx`.

## Quick start (local development / mock printer mode)

```bash
npm install
npm run start:dev
```

Then open:
- Admin & Counter Portal: `http://127.0.0.1:4780/admin`
- Customer Portal: `http://127.0.0.1:4780/`
- Health check: `http://127.0.0.1:4780/api/health`

On first launch, the setup screen lets you create a single **Business Owner** account (small-shop mode works immediately with one account; additional staff, roles, and branches can be added later).

## Verification

```bash
npm run check:decoupling   # Ensures zero Ashiana Attendance runtime coupling
npm test                   # Runs all automated unit & integration tests
npm run check              # Runs both checks
```

## Documentation

- [MASTER_PROMPT.md](./MASTER_PROMPT.md) — Complete product specification
- [docs/DISCOVERY_REPORT.md](./docs/DISCOVERY_REPORT.md) — Upstream inspection & extraction inventory
- [docs/MIGRATION_PLAN.md](./docs/MIGRATION_PLAN.md) — Reversible data migration guide
- [PROJECT_PLAN.md](./PROJECT_PLAN.md) — Phases, milestones, acceptance criteria
- [PROGRESS.md](./PROGRESS.md) — Verified status of every feature & test
- [ARCHITECTURE.md](./ARCHITECTURE.md) — Component boundaries, data flows, connectivity modes
- [SECURITY.md](./SECURITY.md) — Threat model, RBAC, secrets, file isolation
- [TESTING.md](./TESTING.md) — Automated tests & physical hardware test matrix
- [CHANGELOG.md](./CHANGELOG.md) — Version history
