-- Direct 0%-fee UPI Intent / Dynamic QR payment support for shops and customers.
-- Customer claims are recorded strictly as pending verification; orders are ONLY
-- marked PAID after the shop owner/staff confirms credit in their UPI app.

alter table public.ps_tenants
  add column if not exists upi_id text,
  add column if not exists upi_payee_name text;

alter table public.ps_orders
  add column if not exists customer_upi_ref text,
  add column if not exists customer_paid_claimed_at timestamptz;

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'ps_tenants_upi_id_format_chk'
  ) then
    alter table public.ps_tenants
      add constraint ps_tenants_upi_id_format_chk
      check (upi_id is null or upi_id ~ '^[a-zA-Z0-9._-]{2,64}@[a-zA-Z0-9]{2,32}$');
  end if;
end $$;
