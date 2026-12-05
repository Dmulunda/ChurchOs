-- "Already scheduled" warning: also check preachers (Dec 2026).
--
-- get_user_schedule_conflicts() looked at Choir, the preaching
-- moderator, Media & Tech, Ecodem and department shifts, but not the
-- preacher, so scheduling someone who was already preaching that day
-- gave no warning. Same function, with the preacher added (the batch
-- version, get_all_schedule_conflicts_for_date, already had it).
-- Same-department double bookings are checked in the app
-- (js/utils/schedulingConflicts.js).

create or replace function public.get_user_schedule_conflicts(p_user_id uuid, p_date date, p_exclude_department_id uuid)
returns table(department_name text, context text)
language plpgsql
stable security definer
set search_path to 'public'
as $$
begin
  if (select tenant_id from public.profiles where id = p_user_id) is distinct from public.current_tenant_id() then
    return;
  end if;

  if not (
    public.is_super_admin()
    or exists (
      select 1 from public.department_memberships
      where user_id = auth.uid() and department_id = p_exclude_department_id
        and role in ('admin', 'secretary') and status = 'approved'
    )
  ) then
    return;
  end if;

  return query
  select d.name, 'Choir (' || sps.voice_part::text || ')'
  from public.service_plan_singers sps
  join public.service_plans sp on sp.id = sps.service_plan_id
  join public.departments d on d.key = 'choir' and d.tenant_id = public.current_tenant_id()
  where sps.singer_id = p_user_id and sp.date = p_date and sp.status <> 'draft'
    and d.id is distinct from p_exclude_department_id

  union all

  select d.name, 'Preaching (moderator)'
  from public.preaching_schedule ps
  join public.departments d on d.key = 'preaching' and d.tenant_id = public.current_tenant_id()
  where ps.moderator_id = p_user_id and ps.date = p_date
    and d.id is distinct from p_exclude_department_id

  union all

  select d.name, 'Preaching (preacher)'
  from public.preaching_schedule ps
  join public.departments d on d.key = 'preaching' and d.tenant_id = public.current_tenant_id()
  where ps.preacher_id = p_user_id and ps.date = p_date
    and d.id is distinct from p_exclude_department_id

  union all

  select d.name, 'Media & Tech (' || mta.role::text || ')'
  from public.media_tech_assignments mta
  join public.departments d on d.key = 'media_tech' and d.tenant_id = public.current_tenant_id()
  where mta.user_id = p_user_id and mta.date = p_date
    and d.id is distinct from p_exclude_department_id

  union all

  select d.name, 'Ecodem (' || es.age_group::text || ')'
  from public.ecodem_session_workers esw
  join public.ecodem_sessions es on es.id = esw.session_id
  join public.departments d on d.key = 'ecodem' and d.tenant_id = public.current_tenant_id()
  where esw.user_id = p_user_id and es.date = p_date
    and d.id is distinct from p_exclude_department_id

  union all

  select d.name, ds.title
  from public.department_shift_assignments dsa
  join public.department_shifts ds on ds.id = dsa.shift_id
  join public.departments d on d.id = ds.department_id
  where dsa.user_id = p_user_id and ds.date = p_date
    and d.id is distinct from p_exclude_department_id

  union all

  select null::text, 'reported absent'
  where exists (
    select 1 from public.absence_reports
    where user_id = p_user_id and absence_date = p_date
  );
end;
$$;
