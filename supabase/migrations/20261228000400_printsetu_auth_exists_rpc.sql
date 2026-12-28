-- Server-only helper to verify whether an Auth email exists before sending password recovery.
create or replace function public.ps_auth_user_exists(p_email text)
returns boolean
language sql
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from auth.users
    where lower(email) = lower(trim(coalesce(p_email, '')))
  );
$$;

revoke all on function public.ps_auth_user_exists(text) from public, anon, authenticated;
grant execute on function public.ps_auth_user_exists(text) to service_role;

notify pgrst, 'reload schema';
