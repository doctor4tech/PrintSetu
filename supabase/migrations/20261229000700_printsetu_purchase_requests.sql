-- =============================================================================
-- PrintSetu Purchase / Upgrade Requests Inbox (Migration 007)
-- Public website submits via rate-limited Edge Function; only Super Admin reads/replies.
-- Strict RLS with no anon/authenticated policies (service_role Edge Function only).
-- =============================================================================

create table if not exists public.ps_purchase_requests (
  id uuid primary key default gen_random_uuid(),
  request_code text unique not null,
  shop_name text not null,
  city text,
  contact_phone text not null,
  contact_email text,
  plan_id text not null,
  plan_name text,
  billing_cycle text not null default 'MONTHLY' check (billing_cycle in ('MONTHLY', 'YEARLY')),
  counters_needed integer not null default 1 check (counters_needed between 1 and 100),
  quoted_amount_paise bigint not null default 0,
  notes text,
  status text not null default 'NEW' check (status in ('NEW', 'CONTACTED', 'CONVERTED', 'CLOSED')),
  admin_reply text,
  replied_at timestamptz,
  replied_by uuid references auth.users(id) on delete set null,
  source text not null default 'website',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_ps_purchase_requests_status_created
  on public.ps_purchase_requests (status, created_at desc);

alter table public.ps_purchase_requests enable row level security;

revoke all on table public.ps_purchase_requests from public, anon, authenticated;
grant select, insert, update, delete on table public.ps_purchase_requests to service_role;
