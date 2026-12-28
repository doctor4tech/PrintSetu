# PrintSetu — Project Plan

| Phase | Scope | Dependencies | Acceptance Criteria |
|---|---|---|---|
| **1. Discovery & Extraction Plan** | Inspect `erskgaur2008-arch/ashiana-attendance`, catalog PrintSetu modules, defects, coupling, and migration plan | Access to upstream repo | `docs/DISCOVERY_REPORT.md` and `docs/MIGRATION_PLAN.md` grounded in actual source files |
| **2. Foundation** | Independent repo structure, root workspaces, versioned SQLite migrations, shared types, decoupling check | Phase 1 | `npm run check:decoupling` passes; SQLite schema migrates cleanly from empty DB |
| **3. Core Engines** | Pricing engine, print engine (capability + fail-closed balancing + drivers), authentication & RBAC, document processing, synchronization | Phase 2 | Unit tests cover pricing snapshots, printer selection, RBAC matrix, PDF ops, offline reconciliation |
| **4. Local-First Agent & API** | Windows Agent HTTP server, persistent queue worker, device pairing, backup/restore, tamper-evident audit chain, Windows scripts & Electron shell | Phase 3 | End-to-end API tests pass with mock printer; restart recovery flags uncertain jobs for reconciliation |
| **5. Customer Portal PWA** | Responsive QR upload portal, live server estimate, IndexedDB offline queue, secure guest tracking (10 states), integrated photo/ID/template/PDF tools | Phase 4 | Works against local agent HTTP API; guest cannot access another customer's order |
| **6. Counter & Admin Portal** | First-run setup, login, live queue, photocopy mode, printer alerts, billing/payments/invoices/refunds, staff/roles/branches, approvals, inventory, loyalty, reports, audit verifier, backup/restore | Phase 4 | All important buttons call real API endpoints; UI respects permissions and API enforces them |
| **7. Android Counter Shell** | Standalone `com.printsetu.counter` Capacitor configuration, zero Ashiana roles/FCM, packaging validation workflow | Phase 4, 6 | Packaging check passes; APK/AAB build requires Android SDK / CI runner |
| **8. Optional Cloud API & Schema** | Independent Postgres/Supabase migrations, relay API skeleton, HMAC webhook signature verifier & idempotency | Phase 3 | Zero Ashiana tables; duplicate webhooks & spoofed callbacks rejected |
| **9. CI/CD & Installer** | GitHub Actions workflows (Node tests, decoupling, security, Android validation, Windows Inno Setup installer) | Phase 4–8 | PrintSetu-branded installer separates program files from business data directory |
| **10. Physical Hardware & Production Hardening** | Physical Windows printer testing, live payment gateway sandbox/prod verification, code signing, Android APK/AAB signing, pen-test | Target hardware & credentials | Marked **Not run** until performed on real hardware/accounts |
