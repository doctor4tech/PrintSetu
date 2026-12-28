# PrintSetu — Complete Standalone Application Master Prompt

**Document:** `MASTER_PROMPT.md`  
**Product:** PrintSetu  
**Purpose:** Build an independent, production-ready smart printing, photocopy and document-services platform, extracting and improving the PrintSetu functionality currently running inside Ashiana Attendance.

> This document is the product and engineering source of truth. Implement the requirements in phases, keep `PROJECT_PLAN.md` and `PROGRESS.md` updated, and never report a feature as complete until its implementation and relevant tests have been verified.

---

## 1. Role and development responsibility

Act as a senior software architect, full-stack developer, Windows desktop developer, Android developer, database engineer, security engineer, UI/UX designer, DevOps engineer and QA automation engineer.

Build a production-ready system, not a static prototype. Inspect the existing PrintSetu implementation in `erskgaur2008-arch/ashiana-attendance` before extracting it. Identify working features, business rules, APIs, print-agent behaviour, known defects and migration requirements. Preserve proven behaviour where appropriate, but do not copy unrelated Ashiana Attendance modules.

Work in small, reviewable phases. For each phase:
1. Inspect the current repository and architecture.
2. Write an implementation plan.
3. Implement the feature end to end.
4. Add or update automated tests.
5. Run relevant checks and builds.
6. Update documentation and `PROGRESS.md`.
7. Report completed work, remaining work, risks and test evidence.

Never claim a physical printer test, payment-provider test or production deployment succeeded unless it was actually performed.

## 2. Complete separation from Ashiana Attendance

PrintSetu must become a completely independent product with its own:

- GitHub repository and source tree.
- Application branding and visual identity.
- Database and migrations.
- Authentication and authorisation.
- API and backend.
- File storage and retention rules.
- Android application and package identity.
- Windows installer and update mechanism.
- Configuration and environment variables.
- CI/CD workflows, releases and versioning.
- Documentation, monitoring and support process.

Do not retain runtime dependencies on Ashiana Attendance, its database tables, authentication, Supabase project, school-specific roles, application identifiers, secrets or production configuration.

Do not modify or disrupt the live Ashiana Attendance application during extraction. Migrate any existing PrintSetu data only through a documented, verified and reversible migration plan. Do not copy customer files or personal information unnecessarily.

## 3. Product vision

PrintSetu is a digital operating platform for printing shops, photocopy centres, cybercafés, educational institutions and commercial document-service businesses.

It must support:

1. QR-based document submission.
2. Mobile and desktop uploads.
3. Counter-created print orders.
4. Windows printer execution.
5. Multiple printers and safe printer selection.
6. Photocopy workflows.
7. Passport-size photo processing.
8. ID-card creation and printing.
9. PDF and document utilities.
10. Customer order tracking.
11. Pricing, billing and payments.
12. Printer and consumable status.
13. Persistent offline queues.
14. Optional loyalty and rewards.
15. Business reports and branch management.
16. Local operation without internet.
17. Optional secure cloud services.

## 4. Architecture and connectivity

### 4.1 Local-first operation

The Windows computer running the PrintSetu Agent is the local operational hub. Use SQLite for local operational data, including jobs, queue state, printer configuration, pricing snapshots, billing records, settings, audit events and sync state.

Essential shop operations must continue when internet access is unavailable. The local agent must not require a cloud account to perform basic local printing.

### 4.2 Optional cloud

Cloud services are optional. When enabled, use an independent PrintSetu backend and database. Supabase is an acceptable option, but create a separate PrintSetu project.

Optional cloud features include remote uploads, secure remote tracking, multi-device sync, central reports, remote administration and cloud backup.

Do not expose the Windows computer or local database directly to the public internet. Use a secure relay or authenticated cloud API for remote workflows.

### 4.3 Connectivity modes

Support:
- **Local Wi-Fi:** customer devices connect to the shop network and use the local portal/agent.
- **Internet:** customers submit jobs remotely through the shop's secure portal when cloud mode is enabled.

Provide secure pairing, scoped access tokens, rate limits and clear connectivity status. Local and cloud modes must not create duplicate orders when a device reconnects.

## 5. Windows PrintSetu Desktop Agent

Build a reliable Windows application and background print service.

Required features:
- Discover Windows printers.
- Add, configure, prioritise, test and disable printers.
- Monitor connection and queue status.
- Execute and track print jobs.
- Pause and resume queues.
- Cancel, retry and recover failed jobs safely.
- Maintain print history and diagnostic logs.
- Start automatically when configured.
- Provide system-tray controls.
- Expose a secured local API.
- Store local data in SQLite.
- Check for and install verified updates.
- Recover after application or Windows restart.

### 5.1 Print settings

Support black-and-white/colour, copies, page ranges, portrait/landscape, A4/A3/Letter and supported custom sizes, single-sided/duplex where supported, collation where supported, actual size, fit to page, shrink oversized pages and custom scaling.

Every visible setting must be applied to the real print job. Do not implement decorative controls that do not affect output.

### 5.2 Printer capability and load balancing

Track printer name, model, availability, supported paper sizes, colour and duplex capability, queue workload and error state.

Select a printer only when it supports the requested job. Use configurable priority and queue workload for safe load balancing. Never silently route a job to an incompatible printer. Allow an operator to override automatic selection when authorised.

### 5.3 Printer alerts

Support offline, paper-out, paper-jam, low-ink, low-toner and general printer-error alerts. Show numerical supply levels only when reliable driver/hardware telemetry exists. Otherwise show **Status unavailable**. Never fabricate percentages.

## 6. Customer Portal and PWA

Create a responsive customer portal that works on Android, iPhone, tablets and desktop browsers. Customers should not need to install an app for ordinary printing.

Access methods:
- Shop QR code.
- Shop-specific URL.
- Local Wi-Fi portal.
- Secure internet portal when cloud mode is enabled.

Support PDF, DOC, DOCX, JPG, JPEG, PNG and other explicitly supported formats. Validate file type, size, integrity and page count. Show file name, size, page count when available, preview, upload progress and actionable errors.

Customer options include colour mode, duplex, copies, page range, paper size, scaling, orientation and available extra services. Show a price estimate, then recalculate and validate the final amount in the trusted local pricing engine or backend. Never trust a browser-supplied total.

### 6.1 Customer order tracking

Show a secure order reference, submission time, payment state and print progress. Use these states where applicable:

`UPLOADED`, `PROCESSING`, `AWAITING_PAYMENT`, `PAYMENT_CONFIRMED`, `QUEUED`, `PRINTING`, `COMPLETED`, `FAILED`, `CANCELLED`, `COLLECTED`.

Do not expose another customer's order or document. Guest access must use unguessable, expiring references/tokens.

## 7. Android Counter Portal

Create a separate Android application.

**Application ID:** `com.printsetu.counter`

Do not include Ashiana Attendance modules or identifiers. The Windows Agent executes PC-connected printer jobs; Android must communicate through authenticated PrintSetu APIs and must not assume direct USB printing.

Features:
- Secure login and session management.
- Dashboard and live queue.
- Incoming customer orders.
- Document upload and review.
- Print settings and printer selection.
- Photocopy mode.
- ID-card and passport-photo workflows.
- PDF processing.
- Job approval, cancellation and retry.
- Billing and payment recording.
- Customer service selection.
- Print history and permitted reports.
- Profile and logout.
- Update checking and version display.
- Clear loading, offline, error and retry states.

All important actions must use real backend/local-agent operations. Do not ship mock buttons in production.

## 8. Photocopy mode

Support single- and multi-page jobs, copies, colour/B&W, paper size, scaling, actual size, fit to page, shrink oversized pages, printer selection and duplex where supported.

Submit photocopy jobs to the Windows Agent and track actual execution. A queued job is not a successfully printed job. Record failures and partial outcomes distinctly.

## 9. Passport Photo Maker

Implement photo upload, crop, resize, background removal, selectable backgrounds, configurable passport-photo dimensions, multiple photos per sheet, A4 layouts, preview, download and printing.

Make dimensions and layouts configurable by country/use case; do not assume one universal passport-photo size.

Background removal may use Cloudflare, Replicate or another provider through a server-side adapter. Keep API keys out of browser and Android code. Handle provider outages and offer clear errors or a manual-background fallback.

## 10. ID-card printing

Implement independent ID-card templates with front/back design, photo upload, text fields, QR/barcode where needed, configurable dimensions, preview, batch and individual printing, print scaling and PDF export.

Do not require Ashiana student or staff records. Support generic customer-defined data fields and templates.

## 11. PDF and document services

Support PDF preview, page extraction, page selection, rotation, merge, split, compression where reliable, and supported document conversion. Add digital-signature workflows only where legally appropriate and distinguish drawing a visual signature from a cryptographic digital signature.

Validate documents and isolate file-processing operations. Report unsupported or corrupt files clearly.

## 12. Pricing and extra services

Create a configurable pricing engine for:
- A4 B&W and colour per-page pricing.
- A3 and other paper sizes.
- Single-sided and duplex pricing.
- Photocopy.
- Photo printing.
- ID cards.
- Scanning.
- Document processing.
- Extra services.
- Minimum order amounts.
- Discounts.
- Applicable tax configuration.

The trusted pricing engine must validate selected services, page count, copies, paper size, print mode and discounts. Store an immutable pricing snapshot/breakdown with each order so later price changes do not rewrite historical bills.

Never trust customer-side totals. Enforce discount limits and permissions.

## 13. Payments and billing

Support cash, UPI, online payment integration when configured, partial payment when enabled, unpaid/paid/refunded states, transaction history, invoice generation and receipt printing.

Online payment success must be verified server-side with the payment provider. Never trust a browser callback alone. Use idempotency keys and unique provider transaction references to prevent duplicate processing.

Do not store raw card credentials. Keep payment-provider secrets server-side. Financial corrections must be auditable.

## 14. Offline queue and synchronisation

Use a persistent SQLite queue with stable job IDs and idempotency keys.

Requirements:
- Persist files or secure file references and print settings.
- Survive app and Windows restarts.
- Retry sync with backoff.
- Sync automatically when connectivity returns.
- Prevent duplicate orders and payments.
- Preserve status transitions.
- Handle interrupted jobs.
- Expose sync state and error reasons.
- Support safe manual retry.

Never automatically reprint a job whose physical execution is uncertain. Reconcile with the Windows spooler/agent state and require operator confirmation where necessary to prevent duplicate physical prints.

Cloud synchronisation is optional. Local queue operations must work without it.

## 15. Optional customer loyalty

Support customer identification, points or eligible print counts, reward rules, free-print redemption, balance and redemption history.

Use atomic transactions and idempotency to prevent duplicate rewards and concurrent redemptions. Do not use a public hash as proof of identity. Phone-based accounts require verified ownership (for example, OTP) before account access or redemption.

Loyalty must be optional and disableable per shop.

## 16. Business roles, organisation and permissions

Implement backend-enforced Role-Based Access Control (RBAC). Hiding a button in the UI is not authorisation.

### 16.1 Organisation hierarchy

`PrintSetu Platform → Business/Shop → Branch → Staff → Customers`

Support single-shop mode first and design for multi-branch operation. Every record must be scoped to the correct business and, where applicable, branch. Users may have multiple roles and branch assignments. Cross-business access is forbidden unless explicitly authorised by platform policy.

### 16.2 Required roles

1. **Business Owner / Shop Owner** — highest authority within their business. Manages shop profile, staff, branches, pricing, printers, orders, payments, refunds, reports, loyalty, integrations, backups, settings and business access. Cannot access another business or platform-only settings by default.
2. **Business Manager / Shop Manager** — handles daily operations, orders, queues, customer issues, staff supervision and permitted reports. Cannot transfer ownership, delete the business, change owner credentials or exceed configured pricing/refund approval limits.
3. **Counter Operator / Cashier** — creates orders, receives uploads, selects services and print settings, views estimates, records permitted payments, issues receipts and tracks collection. Cannot change base prices or erase transaction history.
4. **Printing Operator / Print Technician** — handles assigned jobs, printers, photocopying, document processing, retries and completion/failure reporting. Cannot modify pricing or payment records, issue refunds or mark an order paid merely because printing is complete.
5. **Accountant / Finance Manager** — handles invoices, payment reconciliation, financial reports, outstanding balances and authorised adjustments/refunds. Cannot manage printers or alter print jobs unless separately granted.
6. **Branch Manager** — manages only assigned branch operations, staff, orders, printers and branch reports. Cannot access other branches or change global settings by default.
7. **Inventory / Supplies Manager** — manages paper, ink, toner, stock, supplier/purchase records and low-stock alerts. Cannot access customer documents or modify prices/payments by default.
8. **Customer** — uploads documents, selects services, views their own estimate/order/receipt, pays through enabled methods and cancels eligible jobs before printing. Cannot view other customers or internal shop functions.
9. **PrintSetu Platform Administrator** — manages platform-wide businesses, plans, releases, platform settings and service health. This is separate from shop ownership. No default unrestricted access to private customer files or shop financial data.
10. **PrintSetu Technical Support** — reviews authorised diagnostics, versions, pairing and support tickets. No default access to customer document contents, financial records, pricing or refunds. Any exceptional access must be explicit, scoped, time-limited and audited.

### 16.3 Granular permission identifiers

Use capabilities such as:

`orders.create`, `orders.view`, `orders.approve`, `orders.cancel`, `printing.execute`, `printing.retry`, `printers.manage`, `pricing.view`, `pricing.modify`, `payments.record`, `payments.reconcile`, `refunds.request`, `refunds.approve`, `reports.financial.view`, `staff.manage`, `branches.manage`, `inventory.manage`, `loyalty.manage`, `settings.security.manage`, `backup.restore`.

Support default role templates, custom roles, individual overrides, branch scoping, temporary expiring grants and immediate revocation. A user cannot grant permissions beyond their own delegation authority.

### 16.4 Approval controls

Support configurable approvals for large refunds, manual payment adjustments, historical corrections, price changes, permission escalation, data restoration and ownership transfer.

Record requester, approver, operation, old/new values, reason, timestamp and related record. Enforce separation of duties where policy requires a second authorised person.

### 16.5 Small-shop mode

One owner account may perform owner, manager, cashier and technician duties. Multiple accounts are not mandatory. Keep one identity and audit trail, and allow staff accounts to be added later.

### 16.6 Security and audit

Support password reset, account activation/deactivation, session expiry, device/session management, optional MFA, login history and failed-login protection. Deactivated users must lose access immediately.

Maintain tamper-evident audit records for sensitive actions. Ordinary staff must not delete audit records.

### 16.7 RBAC acceptance tests

Verify that:
- Customers cannot view another customer's order or files.
- Counter operators cannot change base pricing without permission.
- Technicians cannot approve payments.
- Accountants cannot control printers without permission.
- Branch managers cannot access other branches by default.
- Managers cannot transfer ownership.
- Platform support has no default access to private customer files.
- Deactivated users lose access immediately.
- Users cannot elevate their own permissions.
- Financial adjustments are auditable.
- Single-owner shops can operate without extra accounts.
- API and local-agent endpoints enforce the same permissions as the UI.

## 17. Database design

Use SQLite locally and an independent cloud schema when cloud mode is enabled.

Design entities/tables for:
- businesses/shops and branches
- users, roles, permissions and assignments
- printers and printer capabilities
- print jobs, files, settings, queue and history
- pricing rules and extra services
- orders, payments and invoices
- optional customers and loyalty accounts/transactions
- application settings
- sync records
- audit logs
- inventory and supplier records where enabled

Use primary/foreign keys, indexes, unique constraints, transactions, timestamps, validation and versioned migrations. Do not require customer registration for basic printing; allow guest orders with temporary secure references.

## 18. Security requirements

Implement secure authentication, password hashing, RBAC, session management, local API authentication, device pairing, file validation, size limits, rate limiting, secure transport, encrypted secrets, protected backups, audit logs, data retention and secure deletion.

Customer files must not be exposed through guessable public URLs. Use authenticated or short-lived signed access. Do not expose privileged API keys or Supabase service-role keys in frontend, Android or distributable desktop code.

Treat uploaded documents as untrusted input. Apply malware-aware handling and isolate conversion/preview processes. Restrict printer-control endpoints to authorised paired devices and users.

## 19. Windows installer and updater

Create a signed/reproducible Windows installer where feasible. It must install the Agent and dependencies, create shortcuts, support first-run setup, configure local storage and printer discovery, and support clean uninstall.

Normal upgrades must preserve business data. Offer explicit data removal only as a separate, clearly confirmed uninstall option.

Updater requirements:
- Display installed/latest versions.
- Notify users of updates.
- Verify downloaded packages and signatures/checksums.
- Install safely.
- Preserve database and settings.
- Log update operations.
- Provide rollback/recovery where feasible.

## 20. Android application requirements

Build and release `com.printsetu.counter` with modern Android support, responsive mobile-first UI, secure authentication, reliable APIs, live queue updates, offline-friendly states, retry handling, appropriate notifications, version checks and production APK/AAB builds.

## 21. Administration and shop management

Provide shop profile, branding, logo, address, contact details, QR code, shop URL, staff, roles, pricing, printers, orders, billing, reports, loyalty, settings, backup/restore and updates.

Support single-shop installation initially and a multi-branch-ready data model.

## 22. Reports and analytics

Provide daily, weekly and monthly sales; job counts by status; failed/cancelled jobs; printer utilisation; service-wise revenue; payment breakdown; outstanding balances; loyalty activity; and inventory summaries when enabled.

Support date filters and CSV/PDF export. Respect role and branch permissions. Do not use fabricated dashboard figures in production.

## 23. Backup and restore

Support manual and scheduled local backups, integrity verification, restore validation, safe schema migrations and export of essential business records. Cloud backup is optional.

Require appropriate authorisation and confirmation for restore operations. Record backup/restore events in audit logs. Test recovery, not just backup creation.

## 24. Technology selection

Choose stable, maintainable technologies after inspecting the existing codebase.

Suggested options:
- **Windows Agent:** Node.js or suitable native runtime; Electron or another appropriate desktop framework; SQLite; Windows printing integration.
- **Android:** Native Android or suitable cross-platform framework.
- **Customer/Admin portals:** Responsive web application with PWA support.
- **Backend:** Independent optional API/backend; Supabase is acceptable.
- **Document processing:** Maintained PDF/image libraries with isolated processing.
- **Realtime:** Optional secure realtime updates.

Do not change technology without documenting benefits, migration impact, packaging implications and maintenance cost. Keep print-engine and pricing logic in reusable modules.

## 25. Testing and quality assurance

Create automated tests for authentication, authorisation, uploads, validation, pricing, extra services, queue operations, retry/idempotency, offline persistence, sync, printer selection, print settings, billing, payment verification, loyalty, reports, migrations, backup and restore, and Android integration.

Test scenarios:
- Internet unavailable.
- Local Wi-Fi available.
- Cloud available.
- Printer disconnected/reconnected.
- Paper unavailable or jam reported.
- Print failure and retry.
- Application/Windows restart.
- Duplicate requests.
- Interrupted sync.
- Permission revocation.
- Cross-business and cross-branch access attempts.
- Payment callback spoofing and duplicate webhook delivery.

Use mock printers in CI. Document a separate physical-printer test matrix. Mark hardware-dependent tests as not run until actually performed.

## 26. Suggested repository structure

Adapt the structure to the selected stack, but keep clear module boundaries:

```text
PrintSetu/
├── README.md
├── MASTER_PROMPT.md
├── PROJECT_PLAN.md
├── PROGRESS.md
├── ARCHITECTURE.md
├── SECURITY.md
├── TESTING.md
├── CHANGELOG.md
├── LICENSE
├── apps/
│   ├── windows-agent/
│   ├── android-counter/
│   ├── customer-portal/
│   └── admin-portal/
├── packages/
│   ├── shared-types/
│   ├── pricing-engine/
│   ├── print-engine/
│   ├── document-processing/
│   ├── authentication/
│   ├── database/
│   └── synchronization/
├── services/
│   ├── cloud-api/
│   ├── realtime/
│   └── image-processing/
├── database/
│   ├── migrations/
│   └── seeds/
├── installers/
├── scripts/
├── tests/
├── docs/
└── .github/
    └── workflows/
```

## 27. CI/CD, deployment and release management

Create independent CI/CD workflows for:
- Windows Agent tests and installer builds.
- Android tests and APK/AAB builds.
- Customer portal tests and deployment.
- Admin portal tests and deployment.
- Backend tests and migrations.
- Dependency/security scanning.
- Release packaging and checksums.

Use protected secrets and environment-specific configuration. Never commit real credentials, signing keys or production data. Publish release notes and migration notes. Verify artifacts before declaring a release successful.

## 28. Documentation deliverables

Maintain these documents:
- `README.md` — product overview, prerequisites and quick start.
- `MASTER_PROMPT.md` — this complete product specification.
- `PROJECT_PLAN.md` — milestones, dependencies and acceptance criteria.
- `PROGRESS.md` — implemented, tested, pending and blocked work.
- `ARCHITECTURE.md` — component boundaries, data flows and deployment diagrams.
- `SECURITY.md` — threat model, secrets, access controls and reporting.
- `TESTING.md` — automated and physical test procedures.
- `CHANGELOG.md` — user-visible changes and migration notes.

Documentation must reflect the actual code. Do not mark planned features as implemented.

## 29. Delivery phases

Implement in this order unless repository inspection reveals a documented dependency:

1. **Discovery and extraction plan:** inventory existing PrintSetu code, dependencies, data and workflows.
2. **Foundation:** independent repository structure, build tooling, configuration, database and migrations.
3. **Local Agent:** printer discovery, secure local API, persistent queue and actual print execution.
4. **Counter Portal:** authentication, orders, queue, billing and printer operations.
5. **Customer Portal:** QR upload, settings, trusted pricing and secure tracking.
6. **Business administration:** roles, permissions, staff, pricing, branches and audit.
7. **Document services:** photocopy, PDF, photo maker and ID cards.
8. **Payments and loyalty:** provider verification, reconciliation and optional rewards.
9. **Cloud option:** remote uploads, sync, realtime, backup and multi-branch capabilities.
10. **Production hardening:** security review, accessibility, performance, installer, update and recovery tests.
11. **Release:** CI green, release artifacts verified, documentation updated and rollout instructions published.

Do not skip the local-first foundation to build cloud-only shortcuts.

## 30. Definition of done

A feature is complete only when:
- Its real workflow is implemented end to end.
- UI, API, local agent and database permissions agree.
- Loading, empty, offline, failure and retry states exist.
- Relevant automated tests pass.
- Security and data-scoping checks pass.
- Documentation is updated.
- No placeholder or fake-success behaviour remains.
- Any hardware/provider-dependent verification is explicitly identified.

A release is ready only when required CI checks pass, artifacts are verified, migrations and rollback/recovery are documented, and known limitations are disclosed.

## 31. Final instruction to the coding agent

Start by inspecting the current PrintSetu repository and the existing implementation inside Ashiana Attendance. Produce a discovery report and phased implementation plan before making broad architectural changes.

Build PrintSetu as an independent commercial product. Preserve useful existing printing workflows, remove Ashiana runtime dependencies, enforce business-role permissions at every layer, and prioritise reliable real-world printing, offline operation, data integrity and security over superficial UI completion.

Do not silently invent requirements, credentials, provider capabilities or hardware telemetry. Where a decision is necessary, choose a secure maintainable default and document it. Where an essential decision cannot safely be inferred, ask one focused question.
