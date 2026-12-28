-- =============================================================================
-- PrintSetu SaaS Subscription Plans Seed (Migration 002)
-- All amounts in INR paise (100 paise = ₹1). Editable anytime by Super Admin.
-- =============================================================================

insert into public.ps_plans (
  id, name, description,
  price_monthly_paise, price_yearly_paise,
  max_branches, max_staff, max_printers, max_jobs_per_month, max_storage_mb,
  features, is_public, sort_order
) values
(
  'trial',
  '14-Day Free Trial',
  'Full QR-se-Print access to test with your counter PC and customers.',
  0, 0,
  1, 2, 2, 150, 512,
  '{"loyalty":false,"reports_export":true,"multi_branch":false,"custom_branding":true}'::jsonb,
  false, 0
),
(
  'starter',
  'Starter Shop',
  'For single-counter print & photocopy shops.',
  29900, 299900,
  1, 3, 2, 1500, 2048,
  '{"loyalty":false,"reports_export":true,"multi_branch":false,"custom_branding":true}'::jsonb,
  true, 1
),
(
  'pro',
  'Pro Print Hub',
  'High-volume shops with dual/color printers, loyalty & extra services.',
  69900, 699900,
  2, 10, 6, 8000, 10240,
  '{"loyalty":true,"reports_export":true,"multi_branch":true,"custom_branding":true}'::jsonb,
  true, 2
),
(
  'enterprise',
  'Enterprise / Multi-Branch',
  'Multiple branches, custom quotas, staff RBAC & priority support.',
  149900, 1499900,
  10, 50, 25, 50000, 51200,
  '{"loyalty":true,"reports_export":true,"multi_branch":true,"custom_branding":true,"priority_support":true}'::jsonb,
  true, 3
)
on conflict (id) do nothing;
