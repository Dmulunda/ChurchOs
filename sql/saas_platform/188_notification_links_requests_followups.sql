-- saas 188: ported from Main 195-198 (+200), many-church version.
-- Every notification can carry its department and a link (./?open=...),
-- requests reach whoever handles them, visitor follow-up gets a person
-- in charge, a contact log and daily reminders. Each function takes the
-- church (tenant) from the row it reacts to and only notifies people of
-- that same church. Needs 188a.

alter table public.notifications
  add column if not exists link text,
  add column if not exists department_id uuid references public.departments(id) on delete set null;

-- ---------------------------------------------------------------- helpers
create or replace function public._notify_many(
  p_recipients uuid[], p_type public.notification_type, p_title text, p_body text,
  p_source uuid, p_dept uuid, p_link text, p_tenant uuid)
returns integer
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare v_n integer;
begin
  if p_tenant is null then return 0; end if;
  insert into public.notifications (recipient_id, type, title, body, source_user_id, department_id, link, tenant_id)
  select distinct r, p_type, left(p_title, 300), left(p_body, 1000), p_source, p_dept, p_link, p_tenant
  from unnest(coalesce(p_recipients, '{}'::uuid[])) as r
  join public.profiles p on p.id = r and p.removed_at is null and p.tenant_id = p_tenant
  where r is distinct from p_source and p_title is not null;
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;

create or replace function public._dept_leader_ids(p_dept uuid, p_with_secretary boolean default true)
returns uuid[]
language sql stable
security definer
set search_path to 'public'
as $$
  select coalesce(array_agg(distinct dm.user_id), '{}')
  from public.department_memberships dm
  join public.profiles p on p.id = dm.user_id and p.removed_at is null
  where dm.department_id = p_dept and dm.status = 'approved'
    and (dm.role = 'admin' or (p_with_secretary and dm.role = 'secretary'));
$$;

create or replace function public._pastor_ids(p_tenant uuid)
returns uuid[]
language sql stable
security definer
set search_path to 'public'
as $$
  select coalesce(
    (select array_agg(id) from public.profiles
      where tenant_id = p_tenant and removed_at is null
        and (global_role::text = 'pastor_admin' or coalesce(can_manage_pastoral_cases, false))),
    (select array_agg(id) from public.profiles where tenant_id = p_tenant and removed_at is null and global_role::text = 'super_admin'),
    '{}');
$$;

create or replace function public._pastoral_team_ids(p_tenant uuid)
returns uuid[]
language sql stable
security definer
set search_path to 'public'
as $$
  select coalesce(array_agg(id), '{}') from public.profiles
  where tenant_id = p_tenant and removed_at is null
    and (global_role::text in ('super_admin', 'pastor_admin', 'church_secretary') or coalesce(can_manage_pastoral_cases, false));
$$;

create or replace function public._meeting_office_ids(p_tenant uuid)
returns uuid[]
language sql stable
security definer
set search_path to 'public'
as $$
  select coalesce(array_agg(id), '{}') from public.profiles
  where tenant_id = p_tenant and removed_at is null and global_role::text in ('church_secretary', 'super_admin');
$$;

create or replace function public._finance_team_ids(p_tenant uuid)
returns uuid[]
language sql stable
security definer
set search_path to 'public'
as $$
  select coalesce(array_agg(distinct x.id), '{}') from (
    select p.id from public.profiles p
    where p.tenant_id = p_tenant and p.removed_at is null and p.global_role::text in ('super_admin', 'pastor_admin', 'church_secretary')
    union
    select dm.user_id from public.department_memberships dm
    join public.departments d on d.id = dm.department_id and d.key = 'finance' and d.tenant_id = p_tenant
    join public.profiles p on p.id = dm.user_id and p.removed_at is null
    where dm.status = 'approved' and dm.role in ('admin', 'secretary')
  ) x;
$$;

create or replace function public._dept_prayer_handler_ids(p_dept uuid)
returns uuid[]
language sql stable
security definer
set search_path to 'public'
as $$
  select coalesce(array_agg(distinct dm.user_id), '{}')
  from public.department_memberships dm
  join public.profiles p on p.id = dm.user_id and p.removed_at is null
  where dm.department_id = p_dept and dm.status = 'approved' and dm.role in ('admin', 'secretary');
$$;

create or replace function public.notification_dept_link(p_dept uuid, p_date date default null, p_focus uuid default null)
returns text
language sql stable
set search_path to 'public'
as $$
  select case when d.key = 'choir' then './?open=scheduling&dept=choir'
              else './?open=dept-scheduling&dept=' || d.key end
         || coalesce('&date=' || p_date::text, '')
         || coalesce('&focus=' || p_focus::text, '')
  from public.departments d where d.id = p_dept;
$$;

create or replace function public._dept_dashboard_link(p_dept uuid, p_panel text default null, p_focus uuid default null)
returns text
language sql stable
set search_path to 'public'
as $$
  select case when d.key = 'choir' and p_panel = 'approvals' then './?open=members&dept=choir'
              when d.key = 'choir' then './?open=dashboard&dept=choir'
              else './?open=dept-dashboard&dept=' || d.key end
         || coalesce('&panel=' || p_panel, '') || coalesce('&focus=' || p_focus::text, '')
  from public.departments d where d.id = p_dept;
$$;

revoke all on function public._notify_many(uuid[], public.notification_type, text, text, uuid, uuid, text, uuid) from public, anon, authenticated;
revoke all on function public._dept_leader_ids(uuid, boolean) from public, anon, authenticated;
revoke all on function public._pastor_ids(uuid) from public, anon, authenticated;
revoke all on function public._pastoral_team_ids(uuid) from public, anon, authenticated;
revoke all on function public._meeting_office_ids(uuid) from public, anon, authenticated;
revoke all on function public._finance_team_ids(uuid) from public, anon, authenticated;
revoke all on function public._dept_prayer_handler_ids(uuid) from public, anon, authenticated;

-- Department + link on every new notification that doesn't set them.
create or replace function public.fill_notification_context()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_date date;
  v_match text;
begin
  if new.department_id is null and new.type = 'absence' and new.source_user_id is not null then
    select dm2.department_id into new.department_id
    from public.department_memberships dm1
    join public.department_memberships dm2 on dm2.department_id = dm1.department_id
    where dm1.user_id = new.source_user_id and dm1.status = 'approved'
      and dm2.user_id = new.recipient_id and dm2.status = 'approved'
    order by (dm2.role in ('admin', 'secretary')) desc
    limit 1;
  end if;

  if new.link is null and new.department_id is not null then
    v_match := substring(coalesce(new.title, '') || ' ' || coalesce(new.body, '') from '\d{4}-\d{2}-\d{2}');
    begin
      v_date := v_match::date;
    exception when others then
      v_date := null;
    end;
    new.link := public.notification_dept_link(new.department_id, v_date, null);
  end if;

  if new.link is null then
    new.link := case new.type
      when 'live_started' then './live.html'
      when 'event_reminder' then './?open=events'
      when 'pastoral_visit' then './?open=visits'
      when 'message_request' then './?chat=requests'
      when 'meeting_invite' then './?chat=meetings'
      when 'meeting_starting' then './?chat=meetings'
      else null end;
  end if;
  return new;
end;
$$;

drop trigger if exists fill_notification_context on public.notifications;
create trigger fill_notification_context
  before insert on public.notifications
  for each row execute function public.fill_notification_context();

-- ---------------------------------------------------------------- schedules
create or replace function public.notify_shift_assignment()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_dept_id uuid;
  v_dept_name text;
  v_shift_title text;
  v_shift_date date;
begin
  if new.status <> 'approved' then return new; end if;

  select d.id, d.name, s.title, s.date into v_dept_id, v_dept_name, v_shift_title, v_shift_date
  from public.department_shifts s
  join public.departments d on d.id = s.department_id
  where s.id = new.shift_id;

  if v_dept_name is null then return new; end if;

  insert into public.notifications (recipient_id, type, title, body, source_user_id, tenant_id, department_id, link)
  values (
    new.user_id, 'shift_assigned',
    v_dept_name || ': ' || v_shift_title,
    to_char(v_shift_date, 'FMDay, FMMonth FMDDth'),
    null,
    new.tenant_id, v_dept_id, public.notification_dept_link(v_dept_id, v_shift_date, new.shift_id)
  );
  return new;
end;
$function$;

create or replace function public.notify_shift_changed()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_dept_name text;
  v_what text;
begin
  if new.date is not distinct from old.date and new.title is not distinct from old.title
     and new.notes is not distinct from old.notes then
    return new;
  end if;
  if new.date < (now() at time zone 'America/Toronto')::date then return new; end if;

  select name into v_dept_name from public.departments where id = new.department_id;

  v_what := case
    when new.date is distinct from old.date
      then 'Date: ' || old.date::text || ' → ' || new.date::text
    when new.title is distinct from old.title
      then coalesce(old.title, '') || ' → ' || coalesce(new.title, '')
    else 'Details updated / Détails mis à jour' end;

  insert into public.notifications (recipient_id, type, title, body, source_user_id, department_id, link, tenant_id)
  select distinct dsa.user_id, 'schedule_changed'::public.notification_type,
         coalesce(v_dept_name, '') || ' · Program changed / Programme modifié',
         coalesce(nullif(new.title, ''), 'Service') || ' — ' || new.date::text || E'\n' || v_what,
         auth.uid(), new.department_id,
         public.notification_dept_link(new.department_id, new.date, new.id), new.tenant_id
  from public.department_shift_assignments dsa
  join public.profiles p on p.id = dsa.user_id and p.removed_at is null
  where dsa.shift_id = new.id and dsa.status in ('approved', 'pending')
    and dsa.user_id is distinct from auth.uid();
  return new;
exception when others then
  raise warning 'notify_shift_changed: %', sqlerrm;
  return new;
end;
$$;

drop trigger if exists notify_shift_changed on public.department_shifts;
create trigger notify_shift_changed
  after update of date, title, notes on public.department_shifts
  for each row execute function public.notify_shift_changed();

create or replace function public.send_due_reminders()
returns integer
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_today date := (now() at time zone 'America/Toronto')::date;
  v_count integer := 0;
  v_n integer;
begin
  with base as (
    select 'shift'::text as k, dsa.id as ref_id, dsa.user_id, ds.date,
           d.name || ' — ' || coalesce(nullif(ds.title, ''), 'Service') as label,
           'You serve'::text as en, 'Vous servez'::text as fr, dsa.status = 'pending' as pending, dsa.tenant_id,
           d.id as dept_id, ds.id as focus_id
    from public.department_shift_assignments dsa
    join public.department_shifts ds on ds.id = dsa.shift_id
    join public.departments d on d.id = ds.department_id
    where dsa.status in ('approved', 'pending')
    union all
    select 'choir', r.id, r.singer_id, sp.date,
           'Choir / Chorale — ' || coalesce(nullif(sp.title, ''), 'Service'),
           'You sing', 'Vous chantez', r.status::text = 'pending', r.tenant_id,
           (select d2.id from public.departments d2 where d2.key = 'choir' and d2.tenant_id = r.tenant_id limit 1), sp.id
    from public.service_rsvps r
    join public.service_plans sp on sp.id = r.service_plan_id
    where r.status::text in ('approved', 'pending')
    union all
    select 'media', m.id, m.user_id, m.date,
           'Media & Tech — ' || initcap(replace(m.role::text, '_', ' ')),
           'You serve', 'Vous servez', m.status = 'pending', m.tenant_id,
           (select d2.id from public.departments d2 where d2.key = 'media_tech' and d2.tenant_id = m.tenant_id limit 1), null::uuid
    from public.media_tech_assignments m
    where m.status in ('approved', 'pending')
    union all
    select 'ecodem', w.id, w.user_id, s.date,
           'Ecodim — ' || coalesce(nullif(s.topic, ''), s.age_group::text),
           'You teach', 'Vous enseignez', w.status = 'pending', w.tenant_id,
           (select d2.id from public.departments d2 where d2.key = 'ecodem' and d2.tenant_id = w.tenant_id limit 1), s.id
    from public.ecodem_session_workers w
    join public.ecodem_sessions s on s.id = w.session_id
    where w.status in ('approved', 'pending')
    union all
    select 'preach', ps.id, ps.preacher_id, ps.date,
           'Preaching / Prédication — ' || coalesce(nullif(ps.sermon_theme, ''), 'Service'),
           'You preach', 'Vous prêchez', false, ps.tenant_id,
           (select d2.id from public.departments d2 where d2.key = 'preaching' and d2.tenant_id = ps.tenant_id limit 1), ps.id
    from public.preaching_schedule ps
    where ps.preacher_id is not null
    union all
    select 'moderate', ps.id, ps.moderator_id, ps.date,
           'Moderator / Modérateur — ' || coalesce(nullif(ps.sermon_theme, ''), 'Service'),
           'You lead the service', 'Vous modérez le culte', ps.moderator_status = 'pending', ps.tenant_id,
           (select d2.id from public.departments d2 where d2.key = 'preaching' and d2.tenant_id = ps.tenant_id limit 1), ps.id
    from public.preaching_schedule ps
    where ps.moderator_id is not null and coalesce(ps.moderator_status, 'approved') in ('approved', 'pending')
  ), due as (
    select b.*, (b.date = v_today) as is_today,
           case when b.date = v_today then b.k || '_today' else b.k end as log_kind
    from base b
    join public.profiles p on p.id = b.user_id and p.removed_at is null
    where b.date in (v_today, v_today + 2)
  ), logged as (
    insert into public.reminder_log (kind, ref_id, user_id, tenant_id)
    select log_kind, ref_id, user_id, tenant_id from due
    on conflict do nothing
    returning kind, ref_id, user_id
  )
  insert into public.notifications (recipient_id, type, title, body, source_user_id, tenant_id, department_id, link)
  select due.user_id, 'serve_reminder',
         '⏰ ' || case when due.is_today then 'Today / Aujourd''hui — ' else '' end || due.label,
         case when due.is_today
              then due.en || ' today / ' || due.fr || ' aujourd''hui'
              else due.en || ' on ' || to_char(due.date, 'FMDay, FMMonth FMDD')
                   || ' / ' || due.fr || ' le ' || to_char(due.date, 'DD/MM/YYYY')
         end
         || case when due.pending then ' — Please confirm in the app / Veuillez confirmer dans l''application' else '' end,
         null, due.tenant_id, due.dept_id,
         case when due.dept_id is not null then public.notification_dept_link(due.dept_id, due.date, due.focus_id) end
  from due join logged on logged.kind = due.log_kind and logged.ref_id = due.ref_id and logged.user_id = due.user_id;
  get diagnostics v_n = row_count; v_count := v_count + v_n;

  with meetings as (
    select m.id, m.tenant_id, m.meeting_date, m.meeting_start_time, m.meeting_type, m.meeting_link,
           m.user_id, m.pastor_id,
           coalesce(member.full_name, m.contact_name, 'a member') as member_name,
           coalesce(pastor.full_name, 'the pastor') as pastor_name
    from public.pastor_meeting_requests m
    left join public.profiles member on member.id = m.user_id
    left join public.profiles pastor on pastor.id = m.pastor_id
    where m.status = 'confirmed' and m.meeting_date = v_today + 1
  ), due as (
    select id as ref_id, user_id, tenant_id, meeting_date, meeting_start_time, meeting_type, meeting_link, pastor_name as other_name from meetings where user_id is not null
    union all
    select id, pastor_id, tenant_id, meeting_date, meeting_start_time, meeting_type, meeting_link, member_name from meetings where pastor_id is not null
  ), logged as (
    insert into public.reminder_log (kind, ref_id, user_id, tenant_id)
    select 'meeting', ref_id, user_id, tenant_id from due
    on conflict do nothing
    returning ref_id, user_id
  )
  insert into public.notifications (recipient_id, type, title, body, source_user_id, tenant_id)
  select due.user_id, 'meeting_reminder',
         '⏰ Meeting with ' || due.other_name || ' / Rencontre avec ' || due.other_name,
         'Tomorrow / Demain ' || coalesce(to_char(due.meeting_start_time, 'HH24:MI'), '')
           || case when due.meeting_type = 'online' and due.meeting_link is not null then ' — ' || due.meeting_link else '' end,
         null, due.tenant_id
  from due join logged on logged.ref_id = due.ref_id and logged.user_id = due.user_id;
  get diagnostics v_n = row_count; v_count := v_count + v_n;

  with due as (
    select er.id as ref_id, er.user_id, er.tenant_id, e.title, e.start_at, e.location
    from public.event_registrations er
    join public.events e on e.id = er.event_id
    where er.user_id is not null and er.status = 'confirmed'
      and e.status = 'active' and (e.start_at at time zone 'America/Toronto')::date = v_today + 1
  ), logged as (
    insert into public.reminder_log (kind, ref_id, user_id, tenant_id)
    select 'event', ref_id, user_id, tenant_id from due
    on conflict do nothing
    returning ref_id, user_id
  )
  insert into public.notifications (recipient_id, type, title, body, source_user_id, tenant_id)
  select due.user_id, 'event_reminder', '⏰ ' || due.title,
         'Tomorrow / Demain ' || to_char(due.start_at at time zone 'America/Toronto', 'HH24:MI')
           || coalesce(' — ' || nullif(due.location, ''), ''),
         null, due.tenant_id
  from due join logged on logged.ref_id = due.ref_id and logged.user_id = due.user_id;
  get diagnostics v_n = row_count; v_count := v_count + v_n;

  return v_count;
end;
$function$;

-- ---------------------------------------------------------------- requests
create or replace function public.notify_prayer_request()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_dept uuid;
  v_who text;
  v_n integer;
begin
  select id into v_dept from public.departments where key = 'intercession' and tenant_id = new.tenant_id limit 1;

  if tg_op = 'INSERT' then
    if new.is_private then
      perform public._notify_many(public._pastor_ids(new.tenant_id), 'prayer_request',
        '🙏 Private prayer request / Demande de prière privée',
        'A private prayer request was received. Open the prayer queue to read it. / Une demande privée a été reçue.',
        new.user_id, null, './?panel=prayer-queue', new.tenant_id);
      return new;
    end if;

    v_who := case when coalesce(new.is_anonymous, false) then 'Anonymous / Anonyme'
                  else coalesce(nullif(trim(new.name), ''), (select full_name from public.profiles where id = new.user_id), 'Someone / Quelqu''un') end;
    v_n := public._notify_many(case when v_dept is null then '{}'::uuid[] else public._dept_prayer_handler_ids(v_dept) end, 'prayer_request',
      '🙏 New prayer request / Nouvelle demande de prière',
      v_who || ': ' || left(coalesce(new.request_text, ''), 160),
      new.user_id, v_dept, './?open=dept-dashboard&dept=intercession&panel=prayer-queue', new.tenant_id);
    if v_n = 0 then
      perform public._notify_many(public._pastor_ids(new.tenant_id), 'prayer_request',
        '🙏 New prayer request / Nouvelle demande de prière',
        v_who || ': ' || left(coalesce(new.request_text, ''), 160),
        new.user_id, null, './?panel=prayer-queue', new.tenant_id);
    end if;
    return new;
  end if;

  if new.assigned_to is not null and new.assigned_to is distinct from old.assigned_to then
    perform public._notify_many(array[new.assigned_to], 'task_assigned',
      '🙏 A prayer request was given to you / Une demande de prière vous a été confiée',
      case when new.is_private then 'Private request / Demande privée' else left(coalesce(new.request_text, ''), 160) end,
      auth.uid(), null, './?open=my-tasks', new.tenant_id);
  end if;

  if new.status = 'prayed' and old.status is distinct from 'prayed' and new.user_id is not null then
    perform public._notify_many(array[new.user_id], 'request_update',
      '🙏 We prayed for your request / Nous avons prié pour votre demande',
      left(coalesce(new.request_text, ''), 160), new.handled_by, null, null, new.tenant_id);
  end if;
  return new;
exception when others then
  raise warning 'notify_prayer_request: %', sqlerrm;
  return new;
end;
$$;

drop trigger if exists notify_prayer_request on public.prayer_requests;
create trigger notify_prayer_request
  after insert or update of assigned_to, status on public.prayer_requests
  for each row execute function public.notify_prayer_request();

create or replace function public.notify_join_request()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_dept record;
  v_name text;
  v_n integer;
begin
  select id, key, name into v_dept from public.departments where id = new.department_id;
  if v_dept.id is null then return new; end if;
  select full_name into v_name from public.profiles where id = new.user_id;

  if tg_op = 'INSERT' then
    if new.status <> 'pending' then return new; end if;
    v_n := public._notify_many(public._dept_leader_ids(v_dept.id, false), 'join_request',
      '👋 ' || coalesce(v_name, 'Someone') || ' wants to join ' || v_dept.name || ' / veut rejoindre ' || v_dept.name,
      'Approve or refuse the request on the department dashboard. / Acceptez ou refusez la demande sur le tableau de bord.',
      new.user_id, v_dept.id, public._dept_dashboard_link(v_dept.id, 'approvals'), new.tenant_id);
    if v_n = 0 then
      perform public._notify_many(
        (select coalesce(array_agg(id), '{}') from public.profiles where tenant_id = new.tenant_id and removed_at is null and global_role::text in ('super_admin', 'church_secretary')),
        'join_request',
        '👋 ' || coalesce(v_name, 'Someone') || ' wants to join ' || v_dept.name || ' / veut rejoindre ' || v_dept.name,
        v_dept.name || ' has no admin to approve it. / ' || v_dept.name || ' n''a pas d''admin pour l''approuver.',
        new.user_id, v_dept.id, public._dept_dashboard_link(v_dept.id, 'approvals'), new.tenant_id);
    end if;
    return new;
  end if;

  if old.status = 'pending' and new.status = 'approved' then
    perform public._notify_many(array[new.user_id], 'request_update',
      '✅ Welcome to ' || v_dept.name || ' / Bienvenue dans ' || v_dept.name,
      'Your request to join was accepted. / Votre demande a été acceptée.',
      auth.uid(), v_dept.id, public._dept_dashboard_link(v_dept.id), new.tenant_id);
  elsif old.status = 'pending' and new.status = 'rejected' then
    perform public._notify_many(array[new.user_id], 'request_update',
      v_dept.name || ': request not accepted / demande non acceptée',
      'Your request to join was not accepted. Speak with the department leader for more details. / Parlez au responsable pour plus de détails.',
      auth.uid(), v_dept.id, null, new.tenant_id);
  end if;
  return new;
exception when others then
  raise warning 'notify_join_request: %', sqlerrm;
  return new;
end;
$$;

drop trigger if exists notify_join_request on public.department_memberships;
create trigger notify_join_request
  after insert or update of status on public.department_memberships
  for each row execute function public.notify_join_request();

create or replace function public.notify_finance_request()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_is_budget boolean := tg_table_name = 'budget_requests';
  v_dept_id uuid;
  v_dept_name text;
  v_by uuid;
  v_name text;
  v_amount numeric;
  v_what text;
  v_kind_en text;
  v_kind_fr text;
  v_link text;
begin
  if v_is_budget then
    v_dept_id := new.requesting_department_id; v_by := new.requested_by; v_amount := new.amount;
    v_what := coalesce(nullif(new.title, ''), left(coalesce(new.description, ''), 80));
    v_kind_en := 'Budget request'; v_kind_fr := 'Demande de budget';
    v_link := './?open=budget&panel=fund-requests';
  else
    v_dept_id := new.department_id; v_by := new.requested_by; v_amount := new.amount;
    v_what := left(coalesce(new.note, ''), 80);
    v_kind_en := 'Reimbursement'; v_kind_fr := 'Remboursement';
    v_link := './?open=budget&panel=reimbursements';
  end if;
  select name into v_dept_name from public.departments where id = v_dept_id;
  select full_name into v_name from public.profiles where id = v_by;

  if tg_op = 'INSERT' then
    perform public._notify_many(public._finance_team_ids(new.tenant_id), 'finance_request',
      '💰 ' || v_kind_en || ' / ' || v_kind_fr || coalesce(' — ' || v_dept_name, ''),
      coalesce(v_name, '?') || ' · ' || to_char(v_amount, 'FM999G999G990D00') || ' $' || coalesce(' · ' || nullif(v_what, ''), ''),
      v_by, v_dept_id, v_link, new.tenant_id);
    return new;
  end if;

  if new.status::text is distinct from old.status::text and new.status::text in ('approved', 'rejected') then
    perform public._notify_many(array[v_by], 'request_update',
      case when new.status::text = 'approved'
           then '✅ ' || v_kind_en || ' approved / ' || v_kind_fr || ' approuvé(e)'
           else '❌ ' || v_kind_en || ' refused / ' || v_kind_fr || ' refusé(e)' end,
      to_char(v_amount, 'FM999G999G990D00') || ' $' || coalesce(' · ' || nullif(v_what, ''), '')
        || coalesce(E'\n' || nullif(new.review_note, ''), ''),
      new.resolved_by, v_dept_id, './?open=budget', new.tenant_id);
  end if;
  return new;
exception when others then
  raise warning 'notify_finance_request: %', sqlerrm;
  return new;
end;
$$;

drop trigger if exists notify_finance_request on public.budget_requests;
create trigger notify_finance_request
  after insert or update of status on public.budget_requests
  for each row execute function public.notify_finance_request();
drop trigger if exists notify_finance_request on public.reimbursement_requests;
create trigger notify_finance_request
  after insert or update of status on public.reimbursement_requests
  for each row execute function public.notify_finance_request();

-- Meeting with a pastor: the pastor, the church secretary and Super Admins.
create or replace function public.notify_pastor_meeting_request()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_name text;
  v_pastor text;
begin
  select coalesce(full_name, new.contact_name) into v_name from public.profiles where id = new.user_id;
  v_name := coalesce(v_name, new.contact_name, 'Someone');

  if new.availability_id is not null then
    select full_name into v_pastor from public.profiles where id = new.pastor_id;
    perform public._notify_many(public._meeting_office_ids(new.tenant_id), 'pastor_meeting_booked',
      '🗓 ' || v_name || ' booked a meeting / a réservé une rencontre' || coalesce(' — ' || v_pastor, ''),
      to_char(new.meeting_date, 'DD/MM/YYYY') || coalesce(' ' || to_char(new.meeting_start_time, 'HH24:MI'), '')
        || coalesce(' · ' || new.contact_phone, '') || coalesce(E'\n' || left(new.note, 200), ''),
      new.user_id, null, './?panel=pastor-meetings', new.tenant_id);
    return new;
  end if;

  if new.status <> 'pending' then return new; end if;
  perform public._notify_many(
    (case when new.pastor_id is not null then array[new.pastor_id] else public._pastor_ids(new.tenant_id) end) || public._meeting_office_ids(new.tenant_id),
    'pastor_meeting_booked',
    '🗓 ' || v_name || ' would like to meet a pastor / souhaite rencontrer un pasteur',
    left(coalesce(new.note, ''), 200), new.user_id, null, './?panel=pastor-meetings', new.tenant_id);
  return new;
exception when others then
  raise warning 'notify_pastor_meeting_request: %', sqlerrm;
  return new;
end;
$$;

drop trigger if exists notify_pastor_meeting_request on public.pastor_meeting_requests;
create trigger notify_pastor_meeting_request
  after insert on public.pastor_meeting_requests
  for each row execute function public.notify_pastor_meeting_request();

create or replace function public.notify_urgent_case_viewer()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare v_case record;
begin
  select person_name, need_description, tenant_id into v_case from public.urgent_prayer_cases where id = new.case_id;
  perform public._notify_many(array[new.user_id], 'prayer_request',
    '🚨 Urgent prayer case shared with you / Cas de prière urgent',
    coalesce(v_case.person_name, '') || coalesce(': ' || left(v_case.need_description, 160), ''),
    new.added_by, null, './?open=my-tasks', v_case.tenant_id);
  return new;
exception when others then
  raise warning 'notify_urgent_case_viewer: %', sqlerrm;
  return new;
end;
$$;

drop trigger if exists notify_urgent_case_viewer on public.urgent_prayer_case_viewers;
create trigger notify_urgent_case_viewer
  after insert on public.urgent_prayer_case_viewers
  for each row execute function public.notify_urgent_case_viewer();

-- ---------------------------------------------------------------- visitor follow-up
alter table public.guest_follow_ups
  add column if not exists assigned_to uuid references public.profiles(id) on delete set null,
  add column if not exists assigned_at timestamptz,
  add column if not exists last_contact_at timestamptz,
  add column if not exists contact_count integer not null default 0;

alter table public.guest_follow_up_notes
  add column if not exists method text check (method in ('call', 'text', 'whatsapp', 'visit', 'email', 'in_person')),
  add column if not exists outcome text check (outcome in ('reached', 'no_answer', 'left_message', 'wrong_number'));

create index if not exists guest_follow_ups_assigned_to_idx on public.guest_follow_ups (assigned_to) where removed_at is null;

-- Any department admin of the church (Main 197).
create or replace function public.is_any_department_admin()
returns boolean
language sql stable
security definer
set search_path to 'public'
as $$
  select exists (select 1 from public.department_memberships dm
                 where dm.user_id = auth.uid() and dm.status = 'approved' and dm.role = 'admin'
                   and dm.tenant_id = public.current_tenant_id());
$$;
grant execute on function public.is_any_department_admin() to authenticated;

create policy "guest follow-ups are readable by the person in charge" on public.guest_follow_ups
  for select using (assigned_to = auth.uid());
create policy "guest follow-ups are updated by the person in charge" on public.guest_follow_ups
  for update using (assigned_to = auth.uid()) with check (assigned_to = auth.uid() or assigned_to is null);
create policy "guest follow-ups are readable by any department admin" on public.guest_follow_ups
  for select using (public.is_any_department_admin());
create policy "guest follow-ups are updated by any department admin" on public.guest_follow_ups
  for update using (public.is_any_department_admin()) with check (public.is_any_department_admin());
create policy "guest follow-up notes are readable by the person in charge" on public.guest_follow_up_notes
  for select using (exists (select 1 from public.guest_follow_ups g where g.id = guest_follow_up_id and g.assigned_to = auth.uid()));
create policy "guest follow-up notes are readable by any department admin" on public.guest_follow_up_notes
  for select using (public.is_any_department_admin());

create or replace function public._can_handle_guest(p_id uuid)
returns boolean
language sql stable
security definer
set search_path to 'public'
as $$
  select exists (
    select 1 from public.guest_follow_ups g
    where g.id = p_id and g.tenant_id = public.current_tenant_id() and (
      public.is_pastoral_team()
      or public.is_any_department_admin()
      or (g.assigned_department_id is not null and public.can_write_department(g.assigned_department_id))
      or (g.assigned_department_id is not null and public.can_manage_department(g.assigned_department_id))
      or g.assigned_to = auth.uid()));
$$;

create or replace function public.add_guest_follow_up_note(p_guest_follow_up_id uuid, p_note text)
returns public.guest_follow_up_notes
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_row public.guest_follow_up_notes;
begin
  if (select tenant_id from public.guest_follow_ups where id = p_guest_follow_up_id) is distinct from public.current_tenant_id() then
    raise exception 'Case not found';
  end if;
  if coalesce(trim(p_note), '') = '' then
    raise exception 'Note cannot be empty';
  end if;
  if not public._can_handle_guest(p_guest_follow_up_id) then
    raise exception 'You do not currently hold this case';
  end if;

  insert into public.guest_follow_up_notes (guest_follow_up_id, author_id, note)
  values (p_guest_follow_up_id, auth.uid(), trim(p_note))
  returning * into v_row;
  return v_row;
end;
$function$;

create or replace function public.log_guest_contact(p_id uuid, p_method text, p_outcome text, p_note text default null)
returns public.guest_follow_up_notes
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_row public.guest_follow_up_notes;
  v_label text;
begin
  if not public._can_handle_guest(p_id) then
    raise exception 'You do not currently hold this case';
  end if;
  if p_method not in ('call', 'text', 'whatsapp', 'visit', 'email', 'in_person') then raise exception 'Unknown contact method'; end if;
  if p_outcome not in ('reached', 'no_answer', 'left_message', 'wrong_number') then raise exception 'Unknown outcome'; end if;

  v_label := case p_method when 'call' then '📞' when 'text' then '💬' when 'whatsapp' then '🟢' when 'visit' then '🏠'
                           when 'email' then '✉️' else '🤝' end;
  insert into public.guest_follow_up_notes (guest_follow_up_id, author_id, note, method, outcome)
  values (p_id, auth.uid(), coalesce(nullif(trim(p_note), ''), v_label), p_method, p_outcome)
  returning * into v_row;

  update public.guest_follow_ups
  set last_contact_at = now(),
      contact_count = contact_count + 1,
      status = case when p_outcome = 'reached' and status = 'new_guest' then 'contacted'::public.guest_follow_up_status else status end,
      assigned_to = coalesce(assigned_to, auth.uid()),
      assigned_at = coalesce(assigned_at, case when assigned_to is null then now() end),
      updated_at = now()
  where id = p_id;
  return v_row;
end;
$$;

grant execute on function public.log_guest_contact(uuid, text, text, text) to authenticated;
grant execute on function public.add_guest_follow_up_note(uuid, text) to authenticated;

-- Everyone who can be put in charge of a visitor: pastoral team + every
-- department admin of the church.
create or replace function public.follow_up_assignees()
returns table (id uuid, full_name text, departments text)
language sql stable
security definer
set search_path to 'public'
as $$
  select p.id, p.full_name,
         coalesce(string_agg(distinct d.name, ', '),
                  case p.global_role::text when 'super_admin' then 'Super Admin' when 'pastor_admin' then 'Pastor'
                       when 'church_secretary' then 'Secretary' else '' end) as departments
  from public.profiles p
  left join public.department_memberships dm on dm.user_id = p.id and dm.status = 'approved' and dm.role = 'admin'
  left join public.departments d on d.id = dm.department_id
  where p.removed_at is null
    and p.tenant_id = public.current_tenant_id()
    and (public.is_pastoral_team() or public.is_any_department_admin())
    and (dm.user_id is not null
         or p.global_role::text in ('super_admin', 'pastor_admin', 'church_secretary')
         or coalesce(p.can_manage_pastoral_cases, false))
  group by p.id, p.full_name, p.global_role
  order by p.full_name;
$$;
grant execute on function public.follow_up_assignees() to authenticated;

create or replace function public.notify_guest_follow_up_needed()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_title text;
  v_n int := 0;
  v_intercession uuid;
begin
  if new.full_name is null then
    return new;
  end if;

  v_title := '🤝 ' || new.full_name || ' needs a follow-up / à suivre';

  if new.assigned_department_id is not null then
    v_n := public._notify_many(public._dept_leader_ids(new.assigned_department_id, false), 'guest_follow_up_reminder', v_title,
      'New visitor in your department. Choose who calls them and log the first contact within 2 days. / Choisissez qui l''appelle, premier contact sous 2 jours.',
      new.created_by, new.assigned_department_id,
      public._dept_dashboard_link(new.assigned_department_id, 'guest-cases', new.id), new.tenant_id);
  end if;

  if v_n = 0 then
    perform public._notify_many(
      (select coalesce(array_agg(p.id), '{}') from public.profiles p
        where p.tenant_id = new.tenant_id and p.removed_at is null
          and (p.global_role::text in ('super_admin', 'pastor_admin', 'church_secretary')
               or exists (select 1 from public.church_admins ca where ca.user_id = p.id and ca.tenant_id = new.tenant_id))),
      'guest_follow_up_reminder', v_title,
      'A new visitor was checked in. Send them to a department and log the first contact within 2 days. / Premier contact sous 2 jours.',
      new.created_by, null, './?panel=guest-cases&focus=' || new.id, new.tenant_id);
  end if;

  if coalesce(trim(new.prayer_request), '') <> '' then
    select id into v_intercession from public.departments where key = 'intercession' and tenant_id = new.tenant_id limit 1;
    if v_intercession is not null then
      perform public._notify_many(public._dept_prayer_handler_ids(v_intercession), 'prayer_request',
        '🙏 Prayer request from a visitor / Demande de prière d''un visiteur',
        new.full_name || ': ' || left(new.prayer_request, 160), new.created_by, v_intercession,
        './?open=dept-dashboard&dept=intercession', new.tenant_id);
    end if;
  end if;

  if coalesce(new.wants_pastor_meeting, false) then
    perform public._notify_many(public._pastor_ids(new.tenant_id) || public._meeting_office_ids(new.tenant_id), 'pastor_meeting_booked',
      '🗓 ' || new.full_name || ' would like to meet a pastor / souhaite rencontrer un pasteur',
      coalesce(new.phone, new.email, ''), new.created_by, null, './?panel=guest-cases&focus=' || new.id, new.tenant_id);
  end if;

  return new;
exception when others then
  raise warning 'notify_guest_follow_up_needed: %', sqlerrm;
  return new;
end;
$function$;

create or replace function public.notify_guest_assignee()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
begin
  if new.assigned_to is null or new.assigned_to is not distinct from old.assigned_to then return new; end if;
  if new.assigned_at is null or new.assigned_at = old.assigned_at then new.assigned_at := now(); end if;
  perform public._notify_many(array[new.assigned_to], 'guest_follow_up_reminder',
    '🤝 You are following up ' || coalesce(new.full_name, '') || ' / Vous suivez ' || coalesce(new.full_name, ''),
    coalesce(new.phone, new.email, '') || ' — please contact them within 2 days and log it. / Contactez-le sous 2 jours.',
    auth.uid(), new.assigned_department_id,
    case when new.assigned_department_id is not null
         then public._dept_dashboard_link(new.assigned_department_id, 'guest-cases', new.id)
         else './?panel=guest-cases&focus=' || new.id end, new.tenant_id);
  return new;
exception when others then
  raise warning 'notify_guest_assignee: %', sqlerrm;
  return new;
end;
$$;

drop trigger if exists notify_guest_assignee on public.guest_follow_ups;
create trigger notify_guest_assignee
  before update of assigned_to on public.guest_follow_ups
  for each row execute function public.notify_guest_assignee();

alter table public.reminder_log drop constraint if exists reminder_log_kind_check;
alter table public.reminder_log add constraint reminder_log_kind_check check (
  kind = any (array['shift', 'shift_today', 'choir', 'choir_today', 'media', 'media_today', 'ecodem', 'ecodem_today',
                    'preach', 'preach_today', 'moderate', 'moderate_today', 'meeting', 'event'])
  or kind like 'guest\_%');

-- Daily (each church on its own): no contact after 2 days -> person in
-- charge (or department admins); after 7 days -> pastoral team too;
-- 10 days since the last contact -> again; Mondays -> summary.
create or replace function public.send_guest_follow_up_reminders()
returns integer
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_today date := (now() at time zone 'America/Toronto')::date;
  v_count integer := 0;
  v_n integer;
  g record;
  v_owners uuid[];
  v_team uuid[];
  v_link text;
  v_age integer;
  v_kind text;
  v_rec uuid;
  d record;
begin
  for g in
    select f.*, dep.name as dept_name
    from public.guest_follow_ups f
    left join public.departments dep on dep.id = f.assigned_department_id
    where f.removed_at is null and f.graduated_at is null and f.follow_up_completed_at is null
      and f.full_name is not null
  loop
    v_age := v_today - (g.created_at at time zone 'America/Toronto')::date;
    v_team := public._pastoral_team_ids(g.tenant_id);
    v_owners := case
      when g.assigned_to is not null then array[g.assigned_to]
      when g.assigned_department_id is not null then public._dept_leader_ids(g.assigned_department_id, false)
      else '{}'::uuid[] end;
    if coalesce(array_length(v_owners, 1), 0) = 0 then v_owners := v_team; end if;
    v_link := case when g.assigned_department_id is not null
                   then public._dept_dashboard_link(g.assigned_department_id, 'guest-cases', g.id)
                   else './?panel=guest-cases&focus=' || g.id end;

    if g.last_contact_at is null and v_age >= 2 then
      foreach v_rec in array v_owners loop
        insert into public.reminder_log (kind, ref_id, user_id, tenant_id) values ('guest_first_contact', g.id, v_rec, g.tenant_id) on conflict do nothing;
        get diagnostics v_n = row_count;
        if v_n > 0 then
          v_count := v_count + public._notify_many(array[v_rec], 'guest_follow_up_reminder',
            '⏰ ' || g.full_name || ' is waiting for a call / attend un appel',
            'Arrived ' || v_age || ' days ago. Contact them and tap "Log contact". / Arrivé(e) il y a ' || v_age || ' jours.',
            null, g.assigned_department_id, v_link, g.tenant_id);
        end if;
      end loop;
    end if;

    if g.last_contact_at is null and v_age >= 7 then
      foreach v_rec in array (v_team || v_owners) loop
        insert into public.reminder_log (kind, ref_id, user_id, tenant_id) values ('guest_escalate', g.id, v_rec, g.tenant_id) on conflict do nothing;
        get diagnostics v_n = row_count;
        if v_n > 0 then
          v_count := v_count + public._notify_many(array[v_rec], 'guest_follow_up_reminder',
            '⚠️ Nobody has contacted ' || g.full_name || ' after ' || v_age || ' days / personne ne l''a contacté(e)',
            coalesce(case when g.dept_name is not null then 'Department / Département: ' || g.dept_name || '. ' end, '')
              || 'Please make sure someone calls this week. / Assurez-vous que quelqu''un appelle cette semaine.',
            null, g.assigned_department_id,
            case when v_rec = any (v_team) then './?panel=guest-cases&focus=' || g.id else v_link end, g.tenant_id);
        end if;
      end loop;
    end if;

    if g.last_contact_at is not null and (g.last_contact_at at time zone 'America/Toronto')::date <= v_today - 10 then
      v_kind := 'guest_again_' || to_char(g.last_contact_at at time zone 'America/Toronto', 'YYYYMMDD');
      foreach v_rec in array v_owners loop
        insert into public.reminder_log (kind, ref_id, user_id, tenant_id) values (v_kind, g.id, v_rec, g.tenant_id) on conflict do nothing;
        get diagnostics v_n = row_count;
        if v_n > 0 then
          v_count := v_count + public._notify_many(array[v_rec], 'guest_follow_up_reminder',
            '🔁 Time to check on ' || g.full_name || ' again / Reprendre contact',
            'Last contact ' || ((v_today - (g.last_contact_at at time zone 'America/Toronto')::date)) || ' days ago. Call again, or mark the follow-up complete. / Rappelez ou marquez le suivi terminé.',
            null, g.assigned_department_id, v_link, g.tenant_id);
        end if;
      end loop;
    end if;
  end loop;

  if extract(isodow from v_today) = 1 then
    for d in
      select f.assigned_department_id as dept_id, f.tenant_id,
             count(*) as open_n,
             count(*) filter (where f.last_contact_at is null and v_today - (f.created_at at time zone 'America/Toronto')::date >= 2) as late_n
      from public.guest_follow_ups f
      where f.assigned_department_id is not null and f.removed_at is null and f.graduated_at is null and f.follow_up_completed_at is null
      group by 1, 2
    loop
      v_kind := 'guest_digest_' || to_char(v_today, 'IYYYIW');
      foreach v_rec in array public._dept_leader_ids(d.dept_id, false) loop
        insert into public.reminder_log (kind, ref_id, user_id, tenant_id) values (v_kind, d.dept_id, v_rec, d.tenant_id) on conflict do nothing;
        get diagnostics v_n = row_count;
        if v_n > 0 then
          v_count := v_count + public._notify_many(array[v_rec], 'guest_follow_up_reminder',
            '📋 Follow-ups this week / Suivis cette semaine: ' || d.open_n || ' open / ouverts, ' || d.late_n || ' late / en retard',
            'Open the list to assign people and log contacts. / Ouvrez la liste pour assigner et noter les contacts.',
            null, d.dept_id, public._dept_dashboard_link(d.dept_id, 'guest-cases'), d.tenant_id);
        end if;
      end loop;
    end loop;
  end if;

  return v_count;
end;
$$;

revoke all on function public.send_guest_follow_up_reminders() from public, anon, authenticated;

select cron.unschedule('send-guest-follow-up-reminders')
where exists (select 1 from cron.job where jobname = 'send-guest-follow-up-reminders');
select cron.schedule('send-guest-follow-up-reminders', '10 13 * * *', 'select public.send_guest_follow_up_reminders();');
