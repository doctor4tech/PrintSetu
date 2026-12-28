# PrintSetu — Discovery & Extraction Report

**Source Inspected:** `erskgaur2008-arch/ashiana-attendance` (read-only shallow clone, unmodified)  
**Target Repository:** `doctor4tech/PrintSetu`  
**Date:** 2026-12-28

## 1. Existing PrintSetu Inventory in Ashiana Attendance

| Area | Upstream Files | Reusable Value | Separation / Defect Notes |
|---|---|---|---|
| **Edge Function Backend** | `supabase/functions/qr-print/index.ts`, `pricing.ts`, `printer-balancing.ts`, `*.test.ts` | 45 API actions covering uploads, finalize, counter queue, photocopy, printer pools, telemetry, loyalty, ratings, tracking, customer history, settings, reports. Strong `pdf-lib` page counting and fail-closed printer balancing (`READY`/`PRINTING` only, excluding `WARNING`/`ERROR`/`OFFLINE`/`UNKNOWN`). | Tightly coupled to Ashiana `admin_users` table and `qr_print_*` tables on Ashiana's Supabase project (`oalfzgluqroqbbrulhpr`). Missing multi-business/multi-branch hierarchy, RBAC permission matrix, billing/invoices/refunds/approvals, and full print settings. |
| **Database Migrations** | `supabase/migrations/20261217080000_qr_print.sql` through `20261227050000_printsetu_printer_warning_state.sql` (17 migrations) | Proven schema patterns for stations, jobs, events, services (`LAMINATION`, `SPIRAL_BINDING`, `STAPLING`), pricing rules, printer status (`WARNING` state), idempotency keys, hashed tracking tokens, atomic loyalty ledger RPCs. | Postgres/Supabase-only; `20261217080000_qr_print.sql` writes into Ashiana's `role_portal_module_permissions` table with school roles (`TEACHER`, `PRINCIPAL`, `LIBRARIAN`, etc.). |
| **Windows Print Agent** | `print-agent/agent.mjs`, `choose-printer.ps1`, `show-qr.ps1`, `run-hidden.vbs`, `start-agent.bat`, `config.example.json` | Working Windows PowerShell printer discovery & WMI error detection (`DetectedErrorState`: low paper, out of paper, low toner, paper jam, door open, offline, etc.), SumatraPDF silent printing, Word/PPT COM printing, dry-run mode. | Cloud-only polling loop (`supabaseUrl/functions/v1/qr-print`). No SQLite database, no local HTTP API, no offline operation, no queue pause/resume, no safe interrupted-job reconciliation. Missing `page_range`, `orientation`, `collate`, and custom scaling flags. Immediately deletes temp files after dispatch attempt. |
| **Electron Desktop Shell & Updater** | `print-agent/app/main.js`, `preload.js`, `build-app.js`, `package.json` | Sandbox-safe preload bridge (`contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`), single-instance lock, system tray, HTTPS-only allowlisted updater with resumable downloads and SHA-256 verification. | Hardcodes `PORTAL = "https://erskgaur2008-arch.github.io/ashiana-attendance/qr-print-counter.html"`, `author: "Ashiana Public School"`, and Ashiana GitHub Releases URL. Lacks update audit logging and rollback state. |
| **Windows Installer** | `print-agent/installer/QR-se-Print-Setup.iss`, `printer.ico`, `.github/workflows/build-print-agent-installer.yml` | Clean per-user Inno Setup 6 script bundling Node.js (SHA-256 verified), SumatraPDF, Electron shell, PowerShell helpers. Preserves `config.json` on upgrade. | Hardcodes `AppPublisher=Ashiana Public School`, Ashiana Supabase URL, and anon key. Uninstall deletes `{app}` including `config.json` without separating program files from user business data. |
| **Customer Portal** | `print.html`, `p.html`, `qr.html`, `document-templates.js`, `passport-photo.js` | Responsive mobile-first layout, IndexedDB offline retry queue with `idempotency_key`, 7s live tracking poll, `DocumentTemplates` (Resume, Affidavit, Bonafide), `PassportMaker` (country sizes, crop, background color, A4 sheet layout). | Hardcodes Ashiana title, header, Supabase credentials, `window.AshianaNative` bridge. |
| **Counter Portal** | `qr-print-counter.html`, `assets/vendor/*` | Single-file portal with live queue, photocopy camera flow, PDF signature verification UI, printer pool UI, reports, app updates. | Hardcodes Ashiana auth key (`ashiana-qr-print-counter-auth-v1`), `"Verified by Ashiana counter"` text, `window.AshianaNative`, Ashiana GitHub Pages QR URL. Visual signature stamp needs clearer distinction from cryptographic signing. |
| **Android App** | `capacitor.config.ts`, `.github/workflows/validate-printsetu-counter.yml`, `printsetu-counter-launcher.svg`, `printsetu-favicon-*.png`, `printsetu-logo-512.png` | Already reserved dedicated package ID `com.printsetu.counter` and clean PrintSetu brand icons. | Shares `capacitor.config.ts` and build workflow with 6 Ashiana school app variants (`admin`, `staff`, `driver`, `transport`, `student`, `all`). |
| **Existing Tests** | `tests/printsetu-operations.test.mjs`, `tests/printsetu-loyalty-migration.sql`, `pricing.test.ts`, `printer-balancing.test.ts` | Good regression checks (TDZ bug guard, `WARNING` state excluded from balancing, LIKE wildcard sanitization, server-derived page count, loyalty idempotency). | Mostly regex source assertions against monolithic HTML/TS files rather than live end-to-end runtime tests. |

## 2. Key Defects & Architectural Gaps Addressed in Standalone PrintSetu

1. **Complete decoupling:** Zero runtime, database, auth, storage, branding, or CI dependencies on Ashiana Attendance. Automated check enforced by `scripts/check-decoupling.js`.
2. **Local-first SQLite hub:** Core operations run on the Windows Agent PC with SQLite (`node:sqlite` + versioned migrations) and continue when internet is unavailable.
3. **Full 10-role RBAC & multi-branch model:** `Platform -> Business/Shop -> Branch -> Staff -> Customers` with 20+ granular permissions, custom roles, individual overrides, expiring grants, delegation authority checks, approval workflows with separation of duties, and immediate deactivation revocation.
4. **Expanded order state machine:** Implements all 10 required states: `UPLOADED`, `PROCESSING`, `AWAITING_PAYMENT`, `PAYMENT_CONFIRMED`, `QUEUED`, `PRINTING`, `COMPLETED`, `FAILED`, `CANCELLED`, `COLLECTED`.
5. **Trusted pricing & billing engine:** Base per-page pricing by paper size/mode/duplex, photocopy, photo, ID card, scan, doc processing, extra services (`ORDER`/`COPY`/`PAGE`), minimum order, discounts with permission caps, tax, immutable pricing snapshots, payments (cash/UPI/online/partial), server-side payment verification, invoices, and auditable refunds.
6. **Loyalty security fix:** Upstream keyed loyalty redemption on a public phone hash; standalone PrintSetu requires verified ownership (OTP verification challenge or authenticated customer session) before loyalty account access or redemption.
7. **Full print settings & capability safety:** Validates printer compatibility (paper size, color, duplex) before dispatch and applies copies, page ranges, orientation, paper size, scaling (`actual`/`fit`/`shrink`/custom %), and collation. Never silently routes to an incompatible printer.
8. **Safe offline queue & reconciliation:** Never auto-reprints a job whose physical execution is uncertain after a crash/restart — marks it `RECONCILE_REQUIRED` for operator confirmation.
9. **Honest hardware telemetry:** Supply levels remain `null` ("Status unavailable") unless real driver telemetry provides a numeric value. Never fabricates percentages.
10. **Tamper-evident audit logs & tested backup/restore:** SHA-256 hash-chained audit records with integrity verifier endpoint, plus SQLite backup + manifest checksum + restore validation.
11. **Generic ID-card templates & document services:** Customer-defined fields, front/back layouts, QR codes, batch/individual PDF export — zero dependency on school student/staff tables.
12. **Safe installer data preservation:** Separates program files from business data directory so upgrades and standard uninstalls never destroy shop data without explicit confirmation.

## 3. Modules Deliberately NOT Copied from Ashiana Attendance

All school-specific modules were excluded: attendance, geofencing, transport/driver tracking, fees, payroll, report cards, exam admit cards, admission leads CRM, teacher tasks, parent messages, transfer certificates, school gallery, school website CMS, school settings, student/staff passkey locks.

## 4. Upstream Assets Reused Cleanly

- PrintSetu launcher SVG, favicons (`16`, `32`, `192`), logo (`512`), and `printer.ico`.
- Vendor browser libraries (`qrcode.min.js`, `pdf-lib.min.js`, `pdf.min.js`, `pdf.worker.min.js`, `html5-qrcode.min.js`).
- Proven domain logic concepts (fail-closed printer balancing, WMI error code mapping, SHA-256 verified desktop updater, `pdf-lib` page counting, responsive customer/counter UI patterns).
