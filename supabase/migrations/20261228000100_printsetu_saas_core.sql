-- =============================================================================
-- PrintSetu Multi-Tenant QR-se-Print SaaS — Core Schema (Migration 001)
-- Dedicated standalone Supabase project. Zero external app dependencies.
-- Strict tenant isolation via Row Level Security + service_role Edge Function.
-- =============================================================================

create extension if not exists pgcrypto;

-- ── 1. Subscription Plans (managed by Platform Super Admin) ──
create table if not exists public.ps_plans (
  id text primary key,
  name text not null,
  description text,
  price_monthly_paise bigint not null default 0 check (price_monthly_paise >= 0),
  price_yearly_paise bigint not null default 0 check (price_yearly_paise >= 0),
  currency text not null default 'INR',
  max_branches integer not null default 1 check (max_branches >= 1),
  max_staff integer not null default 2 check (max_staff >= 1),
  max_printers integer not null default 2 check (max_printers >= 1),
  max_jobs_per_month integer not null default 500 check (max_jobs_per_month >= 1),
  max_storage_mb integer not null default 512 check (max_storage_mb >= 64),
  features jsonb not null default '{}'::jsonb,
  is_public boolean not null default true,
  is_active boolean not null default true,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ── 2. Tenants (Shops / Businesses) ──
create table if not exists public.ps_tenants (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique check (slug ~ '^[a-z0-9][a-z0-9-]{1,62}$'),
  name text not null check (char_length(btrim(name)) between 2 and 100),
  owner_user_id uuid references auth.users(id) on delete set null,
  plan_id text not null references public.ps_plans(id) default 'trial',
  status text not null default 'TRIAL'
    check (status in ('TRIAL','ACTIVE','PAST_DUE','SUSPENDED','CANCELLED')),
  billing_cycle text not null default 'MONTHLY'
    check (billing_cycle in ('MONTHLY','YEARLY')),
  trial_ends_at timestamptz,
  subscription_started_at timestamptz,
  subscription_ends_at timestamptz,
  monthly_jobs_used integer not null default 0 check (monthly_jobs_used >= 0),
  usage_period_key text not null default to_char(now() at time zone 'UTC', 'YYYY-MM'),
  custom_job_quota integer check (custom_job_quota is null or custom_job_quota >= 1),
  currency text not null default 'INR',
  tax_id text,
  address text,
  contact_phone text,
  contact_email text,
  logo_path text,
  brand_color text not null default '#087ab7',
  loyalty_enabled boolean not null default false,
  notes_internal text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_ps_tenants_status on public.ps_tenants(status);
create index if not exists idx_ps_tenants_owner on public.ps_tenants(owner_user_id);

-- ── 3. Platform Super Admins & Support (isolated from shop tenant users!) ──
create table if not exists public.ps_platform_admins (
  user_id uuid primary key references auth.users(id) on delete cascade,
  role_code text not null default 'PLATFORM_ADMIN'
    check (role_code in ('PLATFORM_ADMIN','PLATFORM_SUPPORT')),
  full_name text not null,
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);

-- ── 4. SaaS Subscription Invoices & Payments ──
create table if not exists public.ps_subscription_invoices (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.ps_tenants(id) on delete cascade,
  plan_id text not null references public.ps_plans(id),
  billing_cycle text not null check (billing_cycle in ('MONTHLY','YEARLY')),
  invoice_number text not null unique,
  amount_paise bigint not null check (amount_paise >= 0),
  currency text not null default 'INR',
  status text not null default 'PENDING'
    check (status in ('PENDING','PAID','FAILED','REFUNDED','CANCELLED')),
  provider text,
  provider_ref text unique,
  idempotency_key text unique,
  period_start timestamptz,
  period_end timestamptz,
  paid_at timestamptz,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_ps_sub_inv_tenant on public.ps_subscription_invoices(tenant_id, created_at desc);

-- ── 5. Shop Branches / QR Counters ──
create table if not exists public.ps_branches (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.ps_tenants(id) on delete cascade,
  name text not null default 'Main Counter',
  short_code text not null unique check (short_code ~ '^[A-Z0-9]{4,16}$'),
  address text,
  contact_phone text,
  is_open boolean not null default true,
  auto_print boolean not null default false,
  auto_balance boolean not null default true,
  queue_paused boolean not null default false,
  default_expire_minutes integer not null default 1440 check (default_expire_minutes between 0 and 43200),
  pricing_config jsonb not null default '{}'::jsonb,
  bw_printers text[] not null default '{}',
  color_printers text[] not null default '{}',
  token_counter integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_ps_branches_tenant on public.ps_branches(tenant_id);

-- ── 6. Tenant Staff & Role Assignments (all 8 shop-level roles) ──
create table if not exists public.ps_tenant_users (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.ps_tenants(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  branch_id uuid references public.ps_branches(id) on delete cascade,
  role_code text not null check (role_code in (
    'BUSINESS_OWNER','BUSINESS_MANAGER','COUNTER_OPERATOR','PRINT_TECHNICIAN',
    'ACCOUNTANT','BRANCH_MANAGER','INVENTORY_MANAGER','CUSTOMER'
  )),
  full_name text,
  is_active boolean not null default true,
  expires_at timestamptz,
  granted_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  unique(tenant_id, user_id, role_code)
);
create index if not exists idx_ps_tenant_users_user on public.ps_tenant_users(user_id);
create index if not exists idx_ps_tenant_users_tenant on public.ps_tenant_users(tenant_id);

-- ── 7. Scoped Print Agent Keys (stored strictly as SHA-256 hash!) ──
create table if not exists public.ps_agent_keys (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.ps_tenants(id) on delete cascade,
  branch_id uuid not null references public.ps_branches(id) on delete cascade,
  label text not null default 'Counter PC',
  key_prefix text not null,
  key_hash text not null unique,
  last_seen_at timestamptz,
  last_version text,
  last_printers text[] not null default '{}',
  revoked_at timestamptz,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists idx_ps_agent_keys_branch on public.ps_agent_keys(branch_id);

-- ── 8. Printers & Honest Telemetry (NULL supply levels = Status unavailable) ──
create table if not exists public.ps_printers (
  branch_id uuid not null references public.ps_branches(id) on delete cascade,
  tenant_id uuid not null references public.ps_tenants(id) on delete cascade,
  printer_name text not null,
  state text not null default 'UNKNOWN'
    check (state in ('READY','PRINTING','WARNING','PAUSED','OFFLINE','ERROR','UNKNOWN')),
  supports_color boolean not null default false,
  supports_duplex boolean not null default false,
  supported_paper_sizes text[] not null default '{A4,LEGAL,LETTER}',
  priority integer not null default 100,
  queue_length integer not null default 0 check (queue_length >= 0),
  paper_level_percent integer check (paper_level_percent is null or paper_level_percent between 0 and 100),
  toner_level_percent integer check (toner_level_percent is null or toner_level_percent between 0 and 100),
  ink_level_percent integer check (ink_level_percent is null or ink_level_percent between 0 and 100),
  alerts text[] not null default '{}',
  status_detail text,
  checked_at timestamptz not null default now(),
  primary key(branch_id, printer_name)
);

-- ── 9. Extra Services per Branch ──
create table if not exists public.ps_extra_services (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.ps_tenants(id) on delete cascade,
  branch_id uuid not null references public.ps_branches(id) on delete cascade,
  service_key text not null,
  label text not null check (char_length(btrim(label)) between 2 and 60),
  price_paise bigint not null default 0 check (price_paise >= 0),
  price_unit text not null default 'ORDER' check (price_unit in ('ORDER','COPY','PAGE')),
  enabled boolean not null default true,
  sort_order integer not null default 0,
  updated_at timestamptz not null default now(),
  unique(branch_id, service_key)
);

-- ── 10. Customer Print Orders, Jobs & Events ──
create table if not exists public.ps_orders (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.ps_tenants(id) on delete cascade,
  branch_id uuid not null references public.ps_branches(id) on delete cascade,
  token_number text not null,
  tracking_token_hash text not null unique,
  tracking_expires_at timestamptz,
  idempotency_key text,
  source_type text not null default 'CUSTOMER_UPLOAD'
    check (source_type in ('CUSTOMER_UPLOAD','COUNTER_ORDER','COUNTER_PHOTOCOPY','PASSPORT_PHOTO','ID_CARD','PDF_UTILITY')),
  customer_name text,
  customer_phone text,
  status text not null default 'UPLOADED' check (status in (
    'UPLOADED','PROCESSING','AWAITING_PAYMENT','PAYMENT_CONFIRMED',
    'QUEUED','PRINTING','COMPLETED','FAILED','CANCELLED','COLLECTED'
  )),
  payment_status text not null default 'UNPAID'
    check (payment_status in ('UNPAID','PARTIALLY_PAID','PAID','PARTIALLY_REFUNDED','REFUNDED')),
  file_name text,
  mime_type text,
  byte_size bigint,
  page_count integer,
  storage_path text unique,
  file_expires_at timestamptz,
  file_deleted_at timestamptz,
  is_color boolean not null default false,
  is_duplex boolean not null default false,
  copies integer not null default 1 check (copies between 1 and 500),
  paper_size text not null default 'A4',
  orientation text not null default 'portrait' check (orientation in ('portrait','landscape')),
  page_range text not null default 'all',
  page_scaling text not null default 'fit' check (page_scaling in ('actual','fit','shrink','custom')),
  custom_scale_percent integer,
  service_keys text[] not null default '{}',
  subtotal_paise bigint not null default 0 check (subtotal_paise >= 0),
  discount_paise bigint not null default 0 check (discount_paise >= 0),
  tax_paise bigint not null default 0 check (tax_paise >= 0),
  total_paise bigint not null default 0 check (total_paise >= 0),
  paid_paise bigint not null default 0 check (paid_paise >= 0),
  refunded_paise bigint not null default 0 check (refunded_paise >= 0),
  pricing_snapshot jsonb not null default '{}'::jsonb,
  requested_printer text,
  assigned_printer text,
  attempts integer not null default 0,
  last_error text,
  reconcile_required boolean not null default false,
  note text,
  rating integer check (rating is null or rating between 1 and 5),
  rating_comment text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  completed_at timestamptz,
  unique(branch_id, idempotency_key)
);
create index if not exists idx_ps_orders_branch_status on public.ps_orders(branch_id, status, created_at asc);
create index if not exists idx_ps_orders_tenant_created on public.ps_orders(tenant_id, created_at desc);

create table if not exists public.ps_order_events (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.ps_tenants(id) on delete cascade,
  order_id uuid not null references public.ps_orders(id) on delete cascade,
  actor_user_id uuid references auth.users(id) on delete set null,
  event_type text not null,
  from_status text,
  to_status text,
  detail jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists idx_ps_order_events_order on public.ps_order_events(order_id, created_at asc);

-- ── 11. Shop Customer Payments ──
create table if not exists public.ps_order_payments (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.ps_tenants(id) on delete cascade,
  branch_id uuid not null references public.ps_branches(id) on delete cascade,
  order_id uuid not null references public.ps_orders(id) on delete cascade,
  method text not null check (method in ('CASH','UPI','ONLINE','LOYALTY')),
  amount_paise bigint not null check (amount_paise > 0),
  status text not null default 'CONFIRMED' check (status in ('PENDING','CONFIRMED','FAILED','REFUNDED')),
  provider_ref text unique,
  idempotency_key text unique,
  recorded_by uuid references auth.users(id) on delete set null,
  note text,
  created_at timestamptz not null default now()
);

-- ── 12. Tamper-Evident Audit Logs (append-only hash chain) ──
create table if not exists public.ps_audit_logs (
  seq bigserial primary key,
  tenant_id uuid references public.ps_tenants(id) on delete set null,
  actor_user_id uuid references auth.users(id) on delete set null,
  action text not null,
  target_type text,
  target_id text,
  old_value jsonb,
  new_value jsonb,
  reason text,
  prev_hash text not null,
  entry_hash text not null,
  created_at timestamptz not null default now()
);
create index if not exists idx_ps_audit_tenant_seq on public.ps_audit_logs(tenant_id, seq desc);

-- ── 13. Private Storage Bucket (signed URLs only — NEVER public!) ──
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'printsetu-files',
  'printsetu-files',
  false,
  52428800,
  array[
    'application/pdf',
    'image/jpeg',
    'image/png',
    'image/webp',
    'text/plain',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.ms-powerpoint',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation'
  ]
)
on conflict (id) do nothing;

-- ── 14. Strict Row Level Security (Default Deny; Edge Function uses service_role) ──
alter table public.ps_plans enable row level security;
alter table public.ps_tenants enable row level security;
alter table public.ps_platform_admins enable row level security;
alter table public.ps_subscription_invoices enable row level security;
alter table public.ps_branches enable row level security;
alter table public.ps_tenant_users enable row level security;
alter table public.ps_agent_keys enable row level security;
alter table public.ps_printers enable row level security;
alter table public.ps_extra_services enable row level security;
alter table public.ps_orders enable row level security;
alter table public.ps_order_events enable row level security;
alter table public.ps_order_payments enable row level security;
alter table public.ps_audit_logs enable row level security;

revoke all on
  public.ps_plans,
  public.ps_tenants,
  public.ps_platform_admins,
  public.ps_subscription_invoices,
  public.ps_branches,
  public.ps_tenant_users,
  public.ps_agent_keys,
  public.ps_printers,
  public.ps_extra_services,
  public.ps_orders,
  public.ps_order_events,
  public.ps_order_payments,
  public.ps_audit_logs
from anon, authenticated;

-- ── 15. Atomic RPCs (service_role only) ──
create or replace function public.ps_next_token_number(p_branch_id uuid)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_code text;
  v_num integer;
begin
  update public.ps_branches
     set token_counter = token_counter + 1,
         updated_at = now()
   where id = p_branch_id
  returning short_code, token_counter into v_code, v_num;
  if v_code is null then
    raise exception 'Branch not found';
  end if;
  return v_code || '-' || lpad(v_num::text, 4, '0');
end;
$$;

create or replace function public.ps_consume_monthly_job_quota(p_tenant_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_tenant public.ps_tenants%rowtype;
  v_plan public.ps_plans%rowtype;
  v_period text := to_char(now() at time zone 'UTC', 'YYYY-MM');
  v_limit integer;
  v_used integer;
begin
  select * into v_tenant from public.ps_tenants where id = p_tenant_id for update;
  if not found then
    return jsonb_build_object('allowed', false, 'reason', 'TENANT_NOT_FOUND');
  end if;

  if v_tenant.status not in ('TRIAL','ACTIVE') then
    return jsonb_build_object('allowed', false, 'reason', 'SUBSCRIPTION_INACTIVE', 'status', v_tenant.status);
  end if;

  if v_tenant.status = 'TRIAL' and v_tenant.trial_ends_at is not null and v_tenant.trial_ends_at <= now() then
    return jsonb_build_object('allowed', false, 'reason', 'TRIAL_EXPIRED');
  end if;

  if v_tenant.status = 'ACTIVE' and v_tenant.subscription_ends_at is not null and v_tenant.subscription_ends_at <= now() then
    return jsonb_build_object('allowed', false, 'reason', 'SUBSCRIPTION_EXPIRED');
  end if;

  select * into v_plan from public.ps_plans where id = v_tenant.plan_id;
  v_limit := coalesce(v_tenant.custom_job_quota, v_plan.max_jobs_per_month, 100);

  if v_tenant.usage_period_key is distinct from v_period then
    v_used := 0;
  else
    v_used := v_tenant.monthly_jobs_used;
  end if;

  if v_used >= v_limit then
    return jsonb_build_object('allowed', false, 'reason', 'QUOTA_EXCEEDED', 'used', v_used, 'limit', v_limit);
  end if;

  update public.ps_tenants
     set usage_period_key = v_period,
         monthly_jobs_used = v_used + 1,
         updated_at = now()
   where id = p_tenant_id;

  return jsonb_build_object('allowed', true, 'used', v_used + 1, 'limit', v_limit, 'period', v_period);
end;
$$;

create or replace function public.ps_claim_next_print_job(p_branch_id uuid, p_order_id uuid, p_printer_name text)
returns public.ps_orders
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_row public.ps_orders%rowtype;
begin
  select * into v_row
    from public.ps_orders
   where id = p_order_id
     and branch_id = p_branch_id
     and status = 'QUEUED'
     and reconcile_required = false
   for update skip locked;

  if not found then
    return null;
  end if;

  update public.ps_orders
     set status = 'PRINTING',
         assigned_printer = p_printer_name,
         attempts = attempts + 1,
         updated_at = now()
   where id = v_row.id
  returning * into v_row;

  return v_row;
end;
$$;

create or replace function public.ps_refund_monthly_job_quota(p_tenant_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_period text := to_char(now() at time zone 'UTC', 'YYYY-MM');
begin
  update public.ps_tenants
     set monthly_jobs_used = greatest(0, monthly_jobs_used - 1),
         updated_at = now()
   where id = p_tenant_id
     and usage_period_key = v_period;
end;
$$;

revoke all on function public.ps_next_token_number(uuid) from anon, authenticated;
revoke all on function public.ps_consume_monthly_job_quota(uuid) from anon, authenticated;
revoke all on function public.ps_refund_monthly_job_quota(uuid) from anon, authenticated;
revoke all on function public.ps_claim_next_print_job(uuid, uuid, text) from anon, authenticated;
