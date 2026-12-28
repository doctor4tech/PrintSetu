# PrintSetu — Architecture

## 1. Local-First Operating Model

```mermaid
flowchart LR
  C["Customer Browser / QR PWA"] -->|Local Wi-Fi HTTP| AG["PrintSetu Windows Agent API"]
  A["Android Counter App (com.printsetu.counter)"] -->|Authenticated LAN or Cloud Relay| AG
  AD["Admin / Counter Web Portal"] -->|Authenticated API| AG
  AG --> DB[("SQLite Local DB (WAL)")]
  AG --> FS["Private File Store"]
  AG --> PE["Print Engine (Capability + Load Balancer)"]
  PE --> WIN["Windows Spooler / SumatraPDF"]
  PE --> MOCK["Mock Printer (CI / Dev)"]
  AG -.->|"Optional encrypted sync (never exposes PC directly)"| CL["Independent Cloud Relay API"]
  CL -.-> CDB[("Optional Cloud Postgres DB")]
```

## 2. Module Boundaries

- **`packages/shared-types`**: Single source of truth for enums, order states (`UPLOADED` → `COLLECTED`), 10 RBAC roles, granular permission strings, validation helpers, and API error codes.
- **`packages/pricing-engine`**: Pure, deterministic pricing calculator + PDF page counter (`pdf-lib`). Always runs server-side/agent-side; browser totals are informational estimates only. Emits immutable `pricing_snapshot` JSON saved with each order.
- **`packages/print-engine`**:
  - Validates printer capability compatibility (color, duplex, paper size) before dispatch — never silently falls back to an incompatible printer.
  - Selects among compatible printers using fail-closed health checks (`READY`/`PRINTING` only; excludes `WARNING`, `ERROR`, `OFFLINE`, `UNKNOWN`) ordered by priority and queue workload.
  - Builds safe SumatraPDF argument lists (copies, duplex, color/monochrome, paper size, orientation, page range, scaling, collation) without shell interpolation.
  - Normalizes hardware telemetry without fabricating ink/toner/paper percentages (`null` = "Status unavailable").
- **`packages/authentication`**:
  - `crypto.scrypt` password hashing with random 16-byte salt and `timingSafeEqual` verification.
  - Opaque 256-bit session tokens, guest tracking tokens, and device pairing tokens — stored exclusively as SHA-256 hashes.
  - Backend-enforced RBAC with default role templates, custom roles, individual user overrides, expiring grants, branch scoping, delegation authority limits, failed-login lockout, and separation-of-duties approval workflows.
- **`packages/database`**:
  - SQLite via built-in `node:sqlite` (`DatabaseSync`) with WAL mode, foreign keys, busy timeout, and versioned SQL migrations (`database/migrations/`).
  - Tamper-evident hash-chained `audit_logs` (`prev_hash` + `entry_hash` via SHA-256).
  - Backup with `VACUUM INTO`, SHA-256 checksum manifest, `PRAGMA integrity_check`, and verified restore.
- **`packages/synchronization`**:
  - Persistent `sync_queue` table with idempotency keys and exponential backoff.
  - Interrupted-job crash recovery: jobs stuck in `PRINTING` across restart are moved to `RECONCILE_REQUIRED` rather than blindly reprinted.
- **`packages/document-processing`**:
  - Magic-byte MIME verification, safe filename sanitization, size bounds, PDF merge/split/rotate/extract via `pdf-lib`.
  - Country-configurable passport photo layout specs and generic customer-defined ID card template engine.
  - Visual signature stamps explicitly separated from cryptographic digital signatures.

## 3. Order Lifecycle State Machine

`UPLOADED` → `PROCESSING` → `AWAITING_PAYMENT` / `PAYMENT_CONFIRMED` → `QUEUED` → `PRINTING` → `COMPLETED` → `COLLECTED`

Terminal / exceptional paths:
- `FAILED` (may transition to `QUEUED` on authorised retry)
- `CANCELLED` (eligible before `PRINTING`)
- `RECONCILE_REQUIRED` (internal recovery flag surfaced when agent restarts mid-`PRINTING`; requires operator confirmation to mark `COMPLETED` or `FAILED`/retry — prevents duplicate physical prints)

## 4. Connectivity Modes

- **Local Wi-Fi (default)**: Agent binds to configurable LAN/loopback interface. Customers scan shop QR pointing to `http://<shop-lan-ip>:4780/?b=<branchCode>`. Works with zero internet.
- **Internet / Hybrid (optional)**: Agent connects outbound to `PRINTSETU_CLOUD_API_URL` using a scoped device token. Customers use the cloud portal. Idempotency keys prevent duplicate orders or payments across reconnects.
