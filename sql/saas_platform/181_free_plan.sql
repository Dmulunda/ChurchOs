-- Free plan for churches of up to 50 members, and Basic raised from 200
-- to 300 members (competitor review, Dec 2026: Church Manager offers a
-- free Starter plan under 50 members; Breeze/Tithely give unlimited
-- people at $72).
--
--   * plans: 'free' (monthly) and 'free_yearly' (yearly) -- one row per
--     billing interval so every plan screen (website, signup picker,
--     in-app Plans & Pricing) lists it under both toggles without any
--     filtering change. $0, no Stripe price, 50 members, 1 admin, 1 super
--     admin, one church, core departments. Same features as Basic
--     (Basic has no gated features), just smaller.
--   * choose_free_plan(): a church's Super Admin moves the church to Free.
--     Refused while a paid Stripe subscription is running (cancel it in
--     Manage billing first) or with more than 50 members.
--   * expire_trials(): a trial that ends with no subscription now moves
--     the church to Free when it has 50 members or fewer, instead of
--     locking it out. Larger churches are still locked out as before.
--   * sync_tenant_stripe_subscription(): a cancelled subscription moves a
--     church of 50 members or fewer to Free instead of leaving it
--     cancelled.
--   * Churches already locked out after their trial, with 50 members or
--     fewer, are moved to Free now (none today: every current church has
--     an owner-set plan).
-- Owner overrides (plan_override_source = 'owner') are never touched by
-- the automatic rules; a church that chooses Free itself clears it.

begin;

update public.plans set max_members = 300 where plan_group = 'basic';

insert into public.plans (key, name, price_cents, billing_interval, plan_group,
  max_extensions, max_super_admins_per_tenant, max_members, storage_gb, max_admins, max_global_admins)
values
  ('free', 'Free', 0, 'monthly', 'free', 0, 1, 50, null, 1, 0),
  ('free_yearly', 'Free', 0, 'yearly', 'free', 0, 1, 50, null, 1, 0)
on conflict (key) do update set
  name = excluded.name, price_cents = 0, billing_interval = excluded.billing_interval,
  plan_group = 'free', stripe_price_id = null, max_extensions = 0,
  max_super_admins_per_tenant = 1, max_members = 50, storage_gb = null,
  max_admins = 1, max_global_admins = 0;

-- Members a church has now (the same count the member limit checks).
create or replace function public.tenant_active_member_count(p_tenant_id uuid)
returns integer
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select count(*)::int from public.profiles where tenant_id = p_tenant_id and removed_at is null;
$$;
revoke all on function public.tenant_active_member_count(uuid) from public, anon;
grant execute on function public.tenant_active_member_count(uuid) to authenticated;

create or replace function public.choose_free_plan()
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_tenant public.tenants;
  v_free public.plans;
begin
  if not public.is_super_admin() then
    raise exception 'only_super_admin';
  end if;
  select * into v_tenant from public.tenants where id = public.current_tenant_id();
  if v_tenant.id is null then raise exception 'no_church'; end if;
  select * into v_free from public.plans where key = 'free';

  if v_tenant.stripe_subscription_id is not null and v_tenant.status <> 'canceled' then
    raise exception 'cancel_subscription_first';
  end if;
  if public.tenant_active_member_count(v_tenant.id) > v_free.max_members then
    raise exception 'too_many_members';
  end if;

  perform set_config('app.bypass_tenant_column_protection', 'on', true);
  -- The church's own choice replaces any plan the platform owner had set.
  update public.tenants
  set plan_id = v_free.id, status = 'active', stripe_subscription_id = null,
      plan_override_source = null, updated_at = now()
  where id = v_tenant.id;
end;
$$;
revoke all on function public.choose_free_plan() from public, anon;
grant execute on function public.choose_free_plan() to authenticated;

create or replace function public.expire_trials()
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_free public.plans;
begin
  perform set_config('app.bypass_tenant_column_protection', 'on', true);
  select * into v_free from public.plans where key = 'free';

  -- Small churches: straight to Free, no lockout.
  update public.tenants t
  set plan_id = v_free.id, status = 'active', updated_at = now()
  where t.status = 'trial' and t.trial_ends_at < now() and t.stripe_subscription_id is null
    and t.plan_override_source is distinct from 'owner'
    and public.tenant_active_member_count(t.id) <= v_free.max_members;

  -- Everyone else: locked out until they choose a plan (unchanged).
  update public.tenants
  set status = 'trial_expired', updated_at = now()
  where status = 'trial' and trial_ends_at < now() and stripe_subscription_id is null
    and plan_override_source is distinct from 'owner';
end;
$$;

create or replace function public.sync_tenant_stripe_subscription(
  p_stripe_customer_id text, p_stripe_subscription_id text, p_status text, p_plan_id uuid,
  p_current_period_end timestamp with time zone default null)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_free public.plans;
begin
  perform set_config('app.bypass_tenant_column_protection', 'on', true);
  select * into v_free from public.plans where key = 'free';

  -- A cancelled subscription leaves a small church on Free.
  if p_status = 'canceled' then
    update public.tenants t
    set plan_id = v_free.id, status = 'active', stripe_subscription_id = null,
        current_period_end = null, updated_at = now()
    where t.stripe_customer_id = p_stripe_customer_id
      and t.plan_override_source is distinct from 'owner'
      and public.tenant_active_member_count(t.id) <= v_free.max_members;
    if found then return; end if;
  end if;

  update public.tenants
  set status = p_status,
      plan_id = case when plan_override_source = 'owner' then plan_id else p_plan_id end,
      stripe_subscription_id = p_stripe_subscription_id,
      current_period_end = p_current_period_end,
      updated_at = now()
  where stripe_customer_id = p_stripe_customer_id;
end;
$$;

-- Churches locked out after their trial that fit in Free: move them now.
do $$
declare v_free public.plans;
begin
  perform set_config('app.bypass_tenant_column_protection', 'on', true);
  select * into v_free from public.plans where key = 'free';
  update public.tenants t
  set plan_id = v_free.id, status = 'active', updated_at = now()
  where t.status = 'trial_expired' and t.stripe_subscription_id is null
    and t.plan_override_source is distinct from 'owner'
    and public.tenant_active_member_count(t.id) <= v_free.max_members;
end $$;

commit;

select pg_notify('pgrst', 'reload schema');
