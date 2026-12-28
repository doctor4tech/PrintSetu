# PrintSetu — Security Policy & Threat Model

## 1. Security Principles
- **Backend-enforced RBAC**: Hiding a button in the UI never grants or denies authority. Every local agent API endpoint and cloud endpoint checks authentication, active user status, business/branch scope, and granular permission.
- **Least privilege & delegation limits**: Users cannot assign roles or permissions beyond their own delegation authority or grant themselves higher privileges.
- **Immediate revocation**: Deactivating a user immediately invalidates active sessions on the next request.
- **Small-shop compatibility**: A single Business Owner account works without creating redundant staff accounts while preserving full auditability.

## 2. Authentication & Session Security
- Passwords hashed with Node `crypto.scrypt` (`N=16384, r=8, p=1`, random 16-byte salt), verified with `crypto.timingSafeEqual`.
- Session tokens, guest tracking tokens, and device pairing tokens are generated with `crypto.randomBytes(32)` and stored **only as SHA-256 hashes** in SQLite.
- Failed-login tracking locks accounts temporarily after repeated failures and records every attempt in `login_history`.
- Optional MFA fields and hooks supported in schema (`mfa_enabled`, `mfa_secret_enc`).

## 3. Customer Data & File Security
- Guest order access requires an unguessable, expiring tracking token (never sequential IDs or public UUID guesses).
- Uploaded files are stored outside web roots in a private `uploads/` directory keyed by opaque UUIDs — never served as guessable public URLs.
- Uploads are checked against explicit allowlists (MIME type + file extension + magic bytes), size limits, and PDF structural validation via `pdf-lib`.
- Executables and script extensions are rejected.
- Retention cleanup deletes expired files according to `PRINTSETU_RETENTION_HOURS`.
- Visual signature drawing/stamping is explicitly labelled as non-cryptographic; legal cryptographic verification is never forged.

## 4. Payments, Pricing & Loyalty
- Prices, discounts, tax, and totals are **always calculated in `packages/pricing-engine` on the trusted agent/backend**. Client-supplied totals are ignored.
- Immutable `pricing_snapshot` stored with each order protects historical bills from later rate changes.
- Online payment confirmation requires server-side verification / HMAC-SHA256 webhook signature verification and idempotency keys (`provider_ref`). Raw card numbers are never accepted or stored.
- Loyalty accounts cannot be accessed or redeemed using only a public phone hash — phone-based redemption requires verified OTP ownership or authenticated customer session.
- Financial adjustments and refunds above configured thresholds require approval with separation of duties (requester ≠ approver).

## 5. Tamper-Evident Audit Logging
- Every sensitive action appends a row to `audit_logs` linking `prev_hash` to the previous row's `entry_hash` (`SHA-256`).
- No API endpoint deletes or modifies audit records.
- `GET /api/audit/verify` recomputes the entire hash chain to detect tampering.

## 6. Secrets & Decoupling
- Real credentials, signing keys, Supabase service-role keys, and payment secrets must never be committed or shipped inside frontend, Android, or desktop client bundles.
- `npm run check:decoupling` fails CI if any Ashiana Attendance identifier or project URL leaks into PrintSetu runtime code.
- Local API security headers (`X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, strict CSP where appropriate) and sliding-window rate limiting are enabled by default.
