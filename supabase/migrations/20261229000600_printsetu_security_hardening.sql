-- =============================================================================
-- PrintSetu Security Hardening Migration (006)
-- 1. Explicitly revoke EXECUTE from PUBLIC (PostgreSQL default grant) on all
--    SECURITY DEFINER RPCs so only service_role can invoke them.
-- 2. Add service_role-only atomic rate-limit table & RPC (no external deps).
-- 3. Add atomic order-payment RPC (FOR UPDATE row lock; blocks CANCELLED).
-- =============================================================================

-- 1. Revoke PUBLIC/anon/authenticated on all privileged SECURITY DEFINER RPCs
revoke all on function public.ps_next_token_number(uuid) from public, anon, authenticated;
revoke all on function public.ps_consume_monthly_job_quota(uuid) from public, anon, authenticated;
revoke all on function public.ps_refund_monthly_job_quota(uuid) from public, anon, authenticated;
revoke all on function public.ps_claim_next_print_job(uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.ps_auth_user_exists(text) from public, anon, authenticated;

grant execute on function public.ps_next_token_number(uuid) to service_role;
grant execute on function public.ps_consume_monthly_job_quota(uuid) to service_role;
grant execute on function public.ps_refund_monthly_job_quota(uuid) to service_role;
grant execute on function public.ps_claim_next_print_job(uuid, uuid, text) to service_role;
grant execute on function public.ps_auth_user_exists(text) to service_role;

-- 2. Rate-limit bucket table (default-deny RLS, service_role only)
create table if not exists public.ps_rate_limits (
  bucket text primary key,
  count integer not null default 1 check (count >= 0),
  reset_at timestamptz not null,
  updated_at timestamptz not null default now()
);
create index if not exists idx_ps_rate_limits_reset on public.ps_rate_limits(reset_at);

alter table public.ps_rate_limits enable row level security;
revoke all on public.ps_rate_limits from public, anon, authenticated;
grant select, insert, update, delete on public.ps_rate_limits to service_role;

create or replace function public.ps_check_rate_limit(
  p_bucket text,
  p_max integer,
  p_window_seconds integer
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_now timestamptz := now();
  v_win interval := make_interval(secs => greatest(10, least(86400, p_window_seconds)));
  v_max integer := greatest(1, least(10000, p_max));
  v_row public.ps_rate_limits%rowtype;
begin
  -- Opportunistic pruning of old expired buckets
  delete from public.ps_rate_limits where reset_at < v_now - interval '1 hour';

  insert into public.ps_rate_limits (bucket, count, reset_at, updated_at)
  values (p_bucket, 1, v_now + v_win, v_now)
  on conflict (bucket) do update
    set count = case when public.ps_rate_limits.reset_at <= v_now then 1 else public.ps_rate_limits.count + 1 end,
        reset_at = case when public.ps_rate_limits.reset_at <= v_now then v_now + v_win else public.ps_rate_limits.reset_at end,
        updated_at = v_now
  returning * into v_row;

  if v_row.count > v_max then
    return jsonb_build_object(
      'allowed', false,
      'count', v_row.count,
      'limit', v_max,
      'retry_after_seconds', greatest(1, ceil(extract(epoch from (v_row.reset_at - v_now)))::integer)
    );
  end if;

  return jsonb_build_object('allowed', true, 'count', v_row.count, 'limit', v_max);
end;
$$;

revoke all on function public.ps_check_rate_limit(text, integer, integer) from public, anon, authenticated;
grant execute on function public.ps_check_rate_limit(text, integer, integer) to service_role;

-- 3. Atomic order payment recording (prevents lost updates & blocks CANCELLED orders)
create or replace function public.ps_record_order_payment(
  p_tenant_id uuid,
  p_order_id uuid,
  p_method text,
  p_amount_paise bigint,
  p_idempotency_key text,
  p_recorded_by uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_order public.ps_orders%rowtype;
  v_existing public.ps_order_payments%rowtype;
  v_paid bigint;
  v_pay_status text;
  v_next_status text;
begin
  if p_method not in ('CASH', 'UPI') or p_amount_paise is null or p_amount_paise <= 0 then
    return jsonb_build_object('ok', false, 'error', 'Invalid payment.', 'code', 400);
  end if;

  select * into v_order
    from public.ps_orders
   where id = p_order_id
     and tenant_id = p_tenant_id
   for update;

  if not found then
    return jsonb_build_object('ok', false, 'error', 'Order not found.', 'code', 404);
  end if;

  if v_order.status = 'CANCELLED' then
    return jsonb_build_object('ok', false, 'error', 'Cannot record payment on a cancelled order.', 'code', 409);
  end if;

  if p_idempotency_key is not null and btrim(p_idempotency_key) <> '' then
    select * into v_existing
      from public.ps_order_payments
     where idempotency_key = p_idempotency_key
     limit 1;
    if found then
      return jsonb_build_object(
        'ok', true,
        'duplicate', true,
        'payment_status', v_order.payment_status,
        'status', v_order.status
      );
    end if;
  end if;

  insert into public.ps_order_payments (
    tenant_id, branch_id, order_id, method, amount_paise, idempotency_key, recorded_by
  ) values (
    v_order.tenant_id, v_order.branch_id, v_order.id, p_method, p_amount_paise,
    nullif(btrim(coalesce(p_idempotency_key, '')), ''), p_recorded_by
  );

  v_paid := v_order.paid_paise + p_amount_paise;
  v_pay_status := case when v_paid >= v_order.total_paise then 'PAID' else 'PARTIALLY_PAID' end;
  v_next_status := case
    when v_pay_status = 'PAID' and v_order.status = 'AWAITING_PAYMENT' then 'QUEUED'
    else v_order.status
  end;

  update public.ps_orders
     set paid_paise = v_paid,
         payment_status = v_pay_status,
         status = v_next_status,
         updated_at = now()
   where id = v_order.id;

  return jsonb_build_object('ok', true, 'payment_status', v_pay_status, 'status', v_next_status, 'paid_paise', v_paid);
end;
$$;

revoke all on function public.ps_record_order_payment(uuid, uuid, text, bigint, text, uuid) from public, anon, authenticated;
grant execute on function public.ps_record_order_payment(uuid, uuid, text, bigint, text, uuid) to service_role;

notify pgrst, 'reload schema';
