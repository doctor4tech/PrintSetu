-- =============================================================================
-- PrintSetu Plan Feature Controls & Per-Shop Overrides (Migration 005)
-- Allows Super Admin to control which features are allowed per subscription plan
-- (e.g. Trial allows core features while locking ID/Passport/Templates) and
-- optionally override individual features per shop.
-- =============================================================================

alter table public.ps_tenants
  add column if not exists feature_overrides jsonb not null default '{}'::jsonb;

-- Merge sensible defaults into seeded plans WITHOUT overwriting any custom values
-- the Super Admin may already have saved (existing keys take precedence on the right).
update public.ps_plans
set features = '{
  "live_queue": true,
  "qr_poster": true,
  "print_tools_doc": true,
  "print_tools_id": false,
  "print_tools_pp": false,
  "print_tools_tpl": false,
  "print_tools_pdf": true,
  "pc_agent": true,
  "custom_branding": true,
  "loyalty": false
}'::jsonb || coalesce(features, '{}'::jsonb)
where id = 'trial';

update public.ps_plans
set features = '{
  "live_queue": true,
  "qr_poster": true,
  "print_tools_doc": true,
  "print_tools_id": true,
  "print_tools_pp": true,
  "print_tools_tpl": true,
  "print_tools_pdf": true,
  "pc_agent": true,
  "custom_branding": true,
  "loyalty": false
}'::jsonb || coalesce(features, '{}'::jsonb)
where id = 'starter';

update public.ps_plans
set features = '{
  "live_queue": true,
  "qr_poster": true,
  "print_tools_doc": true,
  "print_tools_id": true,
  "print_tools_pp": true,
  "print_tools_tpl": true,
  "print_tools_pdf": true,
  "pc_agent": true,
  "custom_branding": true,
  "loyalty": true
}'::jsonb || coalesce(features, '{}'::jsonb)
where id in ('pro', 'enterprise');
