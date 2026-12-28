# PrintSetu — Ashiana Data Migration Plan

This document describes the safe, reversible, opt-in migration procedure if a shop currently running PrintSetu inside `erskgaur2008-arch/ashiana-attendance` wishes to migrate historical configuration to standalone PrintSetu.

## Principles
- **Zero disruption:** Do not modify or shut down the live Ashiana Attendance deployment during export.
- **Data minimization:** Do not copy student/staff records, attendance data, or unnecessary customer files/PII.
- **Reversible:** Import runs in a staging SQLite database first, creates a verified backup before switching, and records every imported mapping in an audit log.
- **Idempotent:** Each imported entity retains an `external_ref` so re-running the migration will not create duplicates.

## Scope of Exportable Data
1. Station/Counter profile -> `businesses` + `branches` (name, short code, address, contact, branding logo).
2. Pricing rules & extra services -> `pricing_rules` + `extra_services`.
3. Printer pool preferences -> `printers` (re-discovered on the target Windows PC; never assumes identical printer names).
4. Optional operator accounts -> `users` + `user_role_assignments` (passwords are NOT exported; operators receive fresh activation/reset flow).
5. Optional historical order ledger summary -> `orders` (metadata & immutable `pricing_snapshot` only; expired files are not copied).

## Steps
1. Export JSON snapshot from the old station admin panel (read-only).
2. Strip any school-specific fields (`school_id`, `role_portal_module_permissions`, `admin_users` references).
3. Validate JSON against PrintSetu schema on a staging database (`PRINTSETU_DATA_DIR=./data-staging`).
4. Run `npm run backup` on staging and verify `PRAGMA integrity_check`.
5. Run side-by-side verification for 1–3 business days before updating the shop's printed QR codes to point to the standalone PrintSetu portal URL.
6. Rollback: stop standalone agent, point shop QR/browser back to previous deployment; no upstream tables were modified.
