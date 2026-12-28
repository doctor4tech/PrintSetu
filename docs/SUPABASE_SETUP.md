# PrintSetu — Multi-Tenant Supabase SaaS Setup Guide

Use this guide to launch PrintSetu as a **multi-tenant QR-se-Print SaaS** on your **own dedicated Supabase project** — where you are the **Super Admin**, shop owners subscribe to plans, customers scan each shop's QR code using **their own 4G/5G mobile internet** (no shop Wi-Fi required), and each shop's Windows PC prints jobs automatically over outbound HTTPS.

> **100% isolated:** Always create a fresh Supabase project exclusively for PrintSetu. Do not reuse any other project's database, auth, or keys.

## Step 1 — Create a Dedicated Supabase Project
1. Go to [supabase.com](https://supabase.com) → **New Project** (e.g. `printsetu-prod`, region `Mumbai (ap-south-1)`).
2. Save your **Project URL** (`https://xxxx.supabase.co`) and **Anon / Publishable Key**.

## Step 2 — Run the Multi-Tenant SaaS Migrations
Using the Supabase CLI (or SQL Editor in the dashboard):
```bash
supabase login
supabase link --project-ref YOUR_PROJECT_REF
supabase db push
```
This creates:
- `ps_plans` (seeds `trial`, `starter` ₹299/mo, `pro` ₹699/mo, `enterprise` ₹1499/mo)
- `ps_tenants`, `ps_subscription_invoices`, `ps_platform_admins`
- `ps_branches` (unique QR `short_code` per shop counter), `ps_tenant_users`, `ps_agent_keys` (SHA-256 hashed!)
- `ps_printers` (honest nullable telemetry + `WARNING` state), `ps_extra_services`
- `ps_orders`, `ps_order_events`, `ps_order_payments`, `ps_audit_logs` (hash-chained)
- Private storage bucket **`printsetu-files`** (never public; 50 MB max; short-lived signed URLs only)
- Atomic RPCs: `ps_next_token_number`, `ps_consume_monthly_job_quota`, `ps_refund_monthly_job_quota`, `ps_claim_next_print_job` (`SKIP LOCKED`)
- Strict **RLS enabled + `REVOKE ALL`** from `anon`/`authenticated` on all operational tables

## Step 3 — Deploy the `printsetu-api` Edge Function
```bash
supabase functions deploy printsetu-api --no-verify-jwt
```
Optional payment webhook secret (for automated subscription renewals):
```bash
supabase secrets set PRINTSETU_PAYMENT_WEBHOOK_SECRET=your_random_webhook_secret
```

## Step 4 — Promote Yourself to Platform Super Admin
1. Create your account in **Supabase → Authentication → Users → Add User** (e.g. `admin@yourprintsetu.com`).
2. Copy your user UUID and run in **SQL Editor**:
```sql
insert into public.ps_platform_admins (user_id, role_code, full_name)
values ('YOUR-USER-UUID', 'PLATFORM_ADMIN', 'Super Admin');
```
3. Open **https://doctor4tech.github.io/PrintSetu/admin/super-admin.html**, enter your Supabase URL, Anon Key, and Super Admin login to manage all shops, plans, renewals, suspensions, and invoices.

## Step 5 — Onboard a Shop Owner & Create Their QR Code
1. Shop owner signs up via Supabase Auth and calls `tenant-signup` (gets a **14-day Trial**, `MAIN` counter, and unique QR `short_code`, e.g. `SHAR4K2`).
2. Their printable QR code URL is:
   ```
   https://doctor4tech.github.io/PrintSetu/?c=SHAR4K2&sb=https://YOUR_PROJECT_REF.supabase.co&key=YOUR_ANON_KEY
   ```
   *(Or copy `apps/customer-portal/cloud-config.example.js` to `cloud-config.js` on your static host to keep the printed QR short: `?c=SHAR4K2`.)*
3. Customers scan that QR on their **own mobile internet (4G/5G)** — no shop Wi-Fi needed!

## Step 6 — Pair the Shop's Windows PC Agent
1. Shop owner calls `agent-key-create` (returns a scoped `pst_...` key once).
2. Install `PrintSetu-Setup.exe` on the shop's Windows PC.
3. Copy `apps/windows-agent/config.example.json` to `%LOCALAPPDATA%\PrintSetuData\config.json` and paste:
   ```json
   {
     "mode": "cloud",
     "supabaseUrl": "https://YOUR_PROJECT_REF.supabase.co",
     "anonKey": "YOUR_SUPABASE_ANON_KEY",
     "agentKey": "pst_SHOP_SCOPED_AGENT_KEY",
     "pollSeconds": 5,
     "dryRun": false
   }
   ```
4. Restart the PrintSetu Agent — it polls outbound over HTTPS, claims queued jobs atomically, downloads via 5-minute signed URLs, prints silently through SumatraPDF, deletes the temp file, and updates the customer's live tracking status!

## Subscription Plans (Default Seed — Editable by Super Admin)

| Plan | Monthly | Yearly | Branches | Staff | Printers | Jobs/Month |
|---|---:|---:|---:|---:|---:|---:|
| `trial` | ₹0 (14 days) | — | 1 | 2 | 2 | 150 |
| `starter` | ₹299 | ₹2,999 | 1 | 3 | 2 | 1,500 |
| `pro` | ₹699 | ₹6,999 | 2 | 10 | 6 | 8,000 |
| `enterprise` | ₹1,499 | ₹14,999 | 10 | 50 | 25 | 50,000 |
