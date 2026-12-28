-- Ensure service_role explicitly has privileges on all PrintSetu SaaS tables, sequences, and RPCs.
-- anon and authenticated remain completely revoked (all access goes through printsetu-api Edge Function).

grant usage on schema public to service_role;

grant select, insert, update, delete on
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
to service_role;

grant usage, select on sequence public.ps_audit_logs_seq_seq to service_role;

grant execute on function public.ps_next_token_number(uuid) to service_role;
grant execute on function public.ps_consume_monthly_job_quota(uuid) to service_role;
grant execute on function public.ps_refund_monthly_job_quota(uuid) to service_role;
grant execute on function public.ps_claim_next_print_job(uuid, uuid, text) to service_role;

notify pgrst, 'reload schema';
