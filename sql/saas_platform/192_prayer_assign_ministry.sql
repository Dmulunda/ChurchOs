-- saas 192 (Main 206): a prayer request can also be given to a whole ministry: every
-- approved member of it is added (each gets the alert and finds it in
-- My tasks). Those rows remember the ministry (via_department_id) so the
-- queue shows "Intercession (29)" as one item and can remove it in one
-- go; people added one by one are kept apart. Private requests stay with
-- the pastoral team, so they cannot go to a ministry.

alter table public.prayer_request_assignees
  add column if not exists via_department_id uuid references public.departments(id) on delete set null;

-- The one-by-one list no longer touches people who came through a ministry.
create or replace function public.set_prayer_assignees(p_request_id uuid, p_user_ids uuid[])
returns void
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  r record;
  v_ids uuid[] := coalesce((select array_agg(distinct x) from unnest(p_user_ids) x where x is not null), '{}');
begin
  select * into r from public.prayer_requests where id = p_request_id and tenant_id = public.current_tenant_id();
  if r.id is null then raise exception 'Not found'; end if;
  if not public._can_dispatch_prayer(p_request_id) then raise exception 'You cannot assign this prayer request'; end if;
  if exists (select 1 from unnest(v_ids) x where not exists (select 1 from public.profiles p where p.id = x and p.removed_at is null and p.tenant_id = r.tenant_id)) then
    raise exception 'Choose active members';
  end if;
  if r.is_private and exists (select 1 from unnest(v_ids) x where not exists (select 1 from public.profiles p where p.id = x and
       (p.global_role::text in ('super_admin', 'pastor_admin', 'church_secretary') or coalesce(p.can_manage_pastoral_cases, false)))) then
    raise exception 'A private prayer request can only be given to the pastoral team';
  end if;

  delete from public.prayer_request_assignees
  where prayer_request_id = p_request_id and via_department_id is null and not (user_id = any (v_ids));
  -- Someone already there through a ministry becomes a one-by-one pick.
  update public.prayer_request_assignees set via_department_id = null
  where prayer_request_id = p_request_id and user_id = any (v_ids);
  insert into public.prayer_request_assignees (prayer_request_id, user_id, assigned_by, tenant_id)
  select p_request_id, x, auth.uid(), r.tenant_id from unnest(v_ids) x
  on conflict do nothing;
  perform public._sync_prayer_assigned_to(p_request_id);
end;
$$;
grant execute on function public.set_prayer_assignees(uuid, uuid[]) to authenticated;

create or replace function public.assign_prayer_to_ministry(p_request_id uuid, p_department_id uuid)
returns integer
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  r record;
  v_n integer;
begin
  select * into r from public.prayer_requests where id = p_request_id and tenant_id = public.current_tenant_id();
  if r.id is null then raise exception 'Not found'; end if;
  if not public._can_dispatch_prayer(p_request_id) then raise exception 'You cannot assign this prayer request'; end if;
  if r.is_private then raise exception 'A private prayer request can only be given to the pastoral team'; end if;
  if not exists (select 1 from public.departments where id = p_department_id and tenant_id = r.tenant_id) then raise exception 'Ministry not found'; end if;

  insert into public.prayer_request_assignees (prayer_request_id, user_id, assigned_by, via_department_id, tenant_id)
  select p_request_id, dm.user_id, auth.uid(), p_department_id, r.tenant_id
  from public.department_memberships dm
  join public.profiles p on p.id = dm.user_id and p.removed_at is null
  where dm.department_id = p_department_id and dm.status = 'approved'
  on conflict do nothing;
  get diagnostics v_n = row_count;
  perform public._sync_prayer_assigned_to(p_request_id);
  return v_n;
end;
$$;
grant execute on function public.assign_prayer_to_ministry(uuid, uuid) to authenticated;

create or replace function public.unassign_prayer_ministry(p_request_id uuid, p_department_id uuid)
returns void
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
begin
  if not public._can_dispatch_prayer(p_request_id) then raise exception 'You cannot assign this prayer request'; end if;
  delete from public.prayer_request_assignees where prayer_request_id = p_request_id and via_department_id = p_department_id
    and tenant_id = public.current_tenant_id();
  perform public._sync_prayer_assigned_to(p_request_id);
end;
$$;
grant execute on function public.unassign_prayer_ministry(uuid, uuid) to authenticated;
