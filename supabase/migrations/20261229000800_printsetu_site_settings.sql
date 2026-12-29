-- =============================================================================
-- PrintSetu Public Site Settings (Migration 008)
-- Stores Super Admin-managed public website settings (e.g. Contact Us details).
-- Strict RLS: only service_role Edge Function reads/writes; public reads via API.
-- =============================================================================

create table if not exists public.ps_site_settings (
  key text primary key,
  value jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null
);

alter table public.ps_site_settings enable row level security;

revoke all on table public.ps_site_settings from public, anon, authenticated;
grant select, insert, update, delete on table public.ps_site_settings to service_role;

insert into public.ps_site_settings (key, value)
values (
  'contact',
  '{
    "enabled": true,
    "button_label": "Contact Us",
    "phone": "",
    "whatsapp": "",
    "email": "",
    "address": "",
    "hours": "Mon–Sat · 9:00 AM – 8:00 PM",
    "note": "Reach out for setup assistance, pricing questions, or multi-branch plans."
  }'::jsonb
)
on conflict (key) do nothing;
