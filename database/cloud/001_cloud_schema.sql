-- PrintSetu Independent Cloud Schema (PostgreSQL / Supabase)
-- ZERO dependencies on any external application tables or auth roles.
-- Deploy ONLY to a dedicated PrintSetu cloud project when cloud mode is enabled.

create extension if not exists pgcrypto;

create table if not exists public.ps_businesses (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  slug text not null unique,
  currency text not null default 'INR',
  loyalty_enabled boolean not null default false,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.ps_branches (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.ps_businesses(id) on delete cascade,
  name text not null,
  code text not null,
  is_open boolean not null default true,
  pricing_config jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (business_id, code)
);

create table if not exists public.ps_sync_events (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.ps_businesses(id) on delete cascade,
  branch_id uuid not null references public.ps_branches(id) on delete cascade,
  idempotency_key text not null unique,
  entity_type text not null,
  entity_id text not null,
  operation text not null,
  payload jsonb not null,
  received_at timestamptz not null default now()
);

create table if not exists public.ps_remote_orders (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.ps_businesses(id) on delete cascade,
  branch_id uuid not null references public.ps_branches(id) on delete cascade,
  idempotency_key text not null,
  tracking_token_hash text not null unique,
  status text not null check (status in (
    'UPLOADED','PROCESSING','AWAITING_PAYMENT','PAYMENT_CONFIRMED',
    'QUEUED','PRINTING','COMPLETED','FAILED','CANCELLED','COLLECTED'
  )),
  pricing_snapshot jsonb not null,
  total_paise bigint not null check (total_paise >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (branch_id, idempotency_key)
);

alter table public.ps_businesses enable row level security;
alter table public.ps_branches enable row level security;
alter table public.ps_sync_events enable row level security;
alter table public.ps_remote_orders enable row level security;

revoke all on public.ps_businesses, public.ps_branches, public.ps_sync_events, public.ps_remote_orders
  from anon, authenticated;
