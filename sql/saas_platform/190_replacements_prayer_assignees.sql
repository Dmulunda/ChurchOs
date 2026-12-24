-- saas 190: ported from Main 203 + 204, many-church version.
--  * "Request a replacement" for every ministry (shifts, Media & Tech,
--    Ecodim, Preaching): ministry_replacement_requests.
--  * A prayer request can be given to several people:
--    prayer_request_assignees.
-- Every row carries the church (tenant_id) and every lookup stays in it.
-- Needs saas 188/189 (and the replacement_request/_response alert types).

create table if not exists public.ministry_replacement_requests (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null default public.current_tenant_id() references public.tenants(id) on delete cascade,
  kind text not null check (kind in ('shift', 'media', 'ecodem', 'preach', 'moderate')),
  assignment_id uuid not null,
  department_id uuid not null references public.departments(id) on delete cascade,
  service_date date not null,
  label text not null,
  requested_by uuid not null references public.profiles(id) on delete cascade,
  target_id uuid references public.profiles(id) on delete set null,
  note text check (char_length(note) <= 500),
  status text not null default 'open' check (status in ('open', 'claimed', 'refused', 'cancelled')),
  claimed_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  resolved_at timestamptz
);
create unique index if not exists ministry_replacement_one_open
  on public.ministry_replacement_requests (kind, assignment_id) where status = 'open';
create index if not exists ministry_replacement_dept_idx
  on public.ministry_replacement_requests (department_id, status, service_date);

alter table public.ministry_replacement_requests enable row level security;
create policy tenant_isolation on public.ministry_replacement_requests as restrictive for all
  using (tenant_id = (select public.current_tenant_id())) with check (tenant_id = (select public.current_tenant_id()));

-- Readable by: the person asking, the person asked, any member of the
-- ministry for an open request to everyone, and the ministry's leaders.
-- All writes go through the functions below.
create policy "replacement requests are readable by those concerned" on public.ministry_replacement_requests
  for select using (
    requested_by = auth.uid() or target_id = auth.uid() or claimed_by = auth.uid()
    or public.can_write_department(department_id)
    or (target_id is null and status = 'open' and exists (
          select 1 from public.department_memberships dm
          where dm.user_id = auth.uid() and dm.department_id = ministry_replacement_requests.department_id and dm.status = 'approved')));
grant select on public.ministry_replacement_requests to authenticated;

-- One assignment, whatever its ministry: who, which ministry, when, what.
create or replace function public._ministry_assignment(p_kind text, p_id uuid)
returns table (user_id uuid, department_id uuid, service_date date, label text, status text)
language sql stable
security definer
set search_path to 'public'
as $$
  select a.user_id, s.department_id, s.date, d.name || ' — ' || coalesce(nullif(s.title, ''), 'Service'), a.status
  from public.department_shift_assignments a
  join public.department_shifts s on s.id = a.shift_id
  join public.departments d on d.id = s.department_id
  where p_kind = 'shift' and a.id = p_id
  union all
  select m.user_id, (select id from public.departments where key = 'media_tech' and tenant_id = m.tenant_id), m.date,
         'Media & Tech — ' || initcap(replace(m.role::text, '_', ' ')), m.status
  from public.media_tech_assignments m where p_kind = 'media' and m.id = p_id
  union all
  select w.user_id, (select id from public.departments where key = 'ecodem' and tenant_id = w.tenant_id), es.date,
         'Ecodim — ' || coalesce(nullif(es.topic, ''), es.age_group::text), w.status
  from public.ecodem_session_workers w join public.ecodem_sessions es on es.id = w.session_id
  where p_kind = 'ecodem' and w.id = p_id
  union all
  select ps.preacher_id, (select id from public.departments where key = 'preaching' and tenant_id = ps.tenant_id), ps.date,
         'Preaching / Prédication — ' || coalesce(nullif(ps.sermon_theme, ''), 'Service'), 'approved'
  from public.preaching_schedule ps where p_kind = 'preach' and ps.id = p_id
  union all
  select ps.moderator_id, (select id from public.departments where key = 'preaching' and tenant_id = ps.tenant_id), ps.date,
         'Moderator / Modérateur — ' || coalesce(nullif(ps.sermon_theme, ''), 'Service'), coalesce(ps.moderator_status, 'approved')
  from public.preaching_schedule ps where p_kind = 'moderate' and ps.id = p_id;
$$;
revoke all on function public._ministry_assignment(text, uuid) from public, anon, authenticated;

-- My upcoming assignments in one ministry, with any open request.
create or replace function public.my_ministry_assignments(p_department_id uuid)
returns table (kind text, assignment_id uuid, service_date date, label text, status text, open_request_id uuid, open_target_id uuid)
language sql stable
security definer
set search_path to 'public'
as $$
  with mine as (
    select 'shift'::text k, a.id from public.department_shift_assignments a
      join public.department_shifts s on s.id = a.shift_id
      where a.user_id = auth.uid() and s.department_id = p_department_id
    union all
    select 'media', m.id from public.media_tech_assignments m
      where m.user_id = auth.uid() and p_department_id = (select id from public.departments where key = 'media_tech' and tenant_id = m.tenant_id)
    union all
    select 'ecodem', w.id from public.ecodem_session_workers w
      where w.user_id = auth.uid() and p_department_id = (select id from public.departments where key = 'ecodem' and tenant_id = w.tenant_id)
    union all
    select 'preach', ps.id from public.preaching_schedule ps
      where ps.preacher_id = auth.uid() and p_department_id = (select id from public.departments where key = 'preaching' and tenant_id = ps.tenant_id)
    union all
    select 'moderate', ps.id from public.preaching_schedule ps
      where ps.moderator_id = auth.uid() and p_department_id = (select id from public.departments where key = 'preaching' and tenant_id = ps.tenant_id)
  )
  select mine.k, mine.id, i.service_date, i.label, i.status, r.id, r.target_id
  from mine
  cross join lateral public._ministry_assignment(mine.k, mine.id) i
  left join public.ministry_replacement_requests r on r.kind = mine.k and r.assignment_id = mine.id and r.status = 'open'
  where i.service_date >= (now() at time zone 'America/Toronto')::date and i.status in ('approved', 'pending')
  order by i.service_date;
$$;
grant execute on function public.my_ministry_assignments(uuid) to authenticated;

-- People who can be asked: approved members of the ministry, minus me.
create or replace function public.ministry_replacement_candidates(p_department_id uuid)
returns table (id uuid, full_name text)
language sql stable
security definer
set search_path to 'public'
as $$
  select p.id, p.full_name from public.department_memberships dm
  join public.profiles p on p.id = dm.user_id and p.removed_at is null
  where dm.department_id = p_department_id and dm.status = 'approved' and dm.user_id <> auth.uid()
    and exists (select 1 from public.department_memberships me
                where me.user_id = auth.uid() and me.department_id = p_department_id and me.status = 'approved')
  order by p.full_name;
$$;
grant execute on function public.ministry_replacement_candidates(uuid) to authenticated;

create or replace function public.request_ministry_replacement(p_kind text, p_assignment_id uuid, p_target uuid default null, p_note text default null)
returns uuid
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  a record;
  v_id uuid;
  v_name text;
  v_recipients uuid[];
  v_link text;
  v_when text;
  v_tenant uuid;
begin
  select * into a from public._ministry_assignment(p_kind, p_assignment_id);
  if a.user_id is null or a.user_id <> auth.uid() then raise exception 'This is not your assignment'; end if;
  if a.service_date < (now() at time zone 'America/Toronto')::date then raise exception 'This service has already passed'; end if;
  if a.status = 'declined' then raise exception 'You already declined this assignment'; end if;
  if p_target is not null and not exists (
       select 1 from public.department_memberships dm join public.profiles p on p.id = dm.user_id and p.removed_at is null
       where dm.user_id = p_target and dm.department_id = a.department_id and dm.status = 'approved') then
    raise exception 'Choose someone from this ministry';
  end if;
  if p_target = auth.uid() then raise exception 'Choose someone else'; end if;

  v_tenant := (select tenant_id from public.departments where id = a.department_id);
  if v_tenant is distinct from public.current_tenant_id() then raise exception 'This is not your assignment'; end if;
  insert into public.ministry_replacement_requests (tenant_id, kind, assignment_id, department_id, service_date, label, requested_by, target_id, note)
  values (v_tenant, p_kind, p_assignment_id, a.department_id, a.service_date, a.label, auth.uid(), p_target, nullif(trim(p_note), ''))
  returning id into v_id;

  select full_name into v_name from public.profiles where id = auth.uid();
  v_link := public.notification_dept_link(a.department_id, a.service_date, null);
  v_when := to_char(a.service_date, 'DD/MM/YYYY');

  v_recipients := case when p_target is not null then array[p_target]
    else (select coalesce(array_agg(dm.user_id), '{}') from public.department_memberships dm
          where dm.department_id = a.department_id and dm.status = 'approved' and dm.user_id <> auth.uid()) end;

  perform public._notify_many(v_recipients, 'replacement_request',
    '🔁 ' || coalesce(v_name, 'Someone') || ' needs a replacement / cherche un remplaçant',
    a.label || ' — ' || v_when || coalesce(E'\n' || nullif(trim(p_note), ''), '')
      || E'\nOpen the schedule and tap "I''ll replace" / Ouvrez le programme et touchez « Je remplace ».',
    auth.uid(), a.department_id, v_link, v_tenant);

  -- Leaders are kept informed (when they were not already told above).
  perform public._notify_many(
    (select coalesce(array_agg(x), '{}') from unnest(public._dept_leader_ids(a.department_id, true)) x where not (x = any (v_recipients))),
    'replacement_request',
    '🔁 ' || coalesce(v_name, 'Someone') || ' asked for a replacement / a demandé un remplaçant',
    a.label || ' — ' || v_when || case when p_target is not null
      then E'\nAsked / Demandé à : ' || coalesce((select full_name from public.profiles where id = p_target), '?') else '' end,
    auth.uid(), a.department_id, v_link, v_tenant);

  return v_id;
end;
$$;
grant execute on function public.request_ministry_replacement(text, uuid, uuid, text) to authenticated;

create or replace function public.claim_ministry_replacement(p_id uuid)
returns void
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  r public.ministry_replacement_requests;
  v_me uuid := auth.uid();
  v_name text;
  v_n integer;
begin
  select * into r from public.ministry_replacement_requests where id = p_id and tenant_id = public.current_tenant_id() for update;
  if r.id is null or r.status <> 'open' then raise exception 'This request is no longer open'; end if;
  if r.requested_by = v_me then raise exception 'This is your own request'; end if;
  if r.target_id is not null and r.target_id <> v_me then raise exception 'This request was sent to someone else'; end if;
  if not exists (select 1 from public.department_memberships dm
                 where dm.user_id = v_me and dm.department_id = r.department_id and dm.status = 'approved') then
    raise exception 'Only members of this ministry can replace';
  end if;

  if r.kind = 'shift' then
    if exists (select 1 from public.department_shift_assignments x
               where x.shift_id = (select shift_id from public.department_shift_assignments where id = r.assignment_id) and x.user_id = v_me) then
      raise exception 'You are already on this service';
    end if;
    update public.department_shift_assignments set user_id = v_me, status = 'approved', reason = null, working_department_id = null
    where id = r.assignment_id and user_id = r.requested_by;
  elsif r.kind = 'media' then
    if exists (select 1 from public.media_tech_assignments x join public.media_tech_assignments m on m.id = r.assignment_id
               where x.date = m.date and x.role = m.role and x.user_id = v_me) then
      raise exception 'You are already on this service';
    end if;
    update public.media_tech_assignments set user_id = v_me, status = 'approved', reason = null, working_department_id = null
    where id = r.assignment_id and user_id = r.requested_by;
  elsif r.kind = 'ecodem' then
    if exists (select 1 from public.ecodem_session_workers x
               where x.session_id = (select session_id from public.ecodem_session_workers where id = r.assignment_id) and x.user_id = v_me) then
      raise exception 'You are already on this service';
    end if;
    update public.ecodem_session_workers set user_id = v_me, status = 'approved', reason = null, working_department_id = null
    where id = r.assignment_id and user_id = r.requested_by;
  elsif r.kind = 'preach' then
    update public.preaching_schedule set preacher_id = v_me where id = r.assignment_id and preacher_id = r.requested_by;
  elsif r.kind = 'moderate' then
    update public.preaching_schedule set moderator_id = v_me, moderator_status = 'approved', moderator_reason = null, moderator_working_department_id = null
    where id = r.assignment_id and moderator_id = r.requested_by;
  end if;
  get diagnostics v_n = row_count;
  if v_n = 0 then
    update public.ministry_replacement_requests set status = 'cancelled', resolved_at = now() where id = p_id;
    raise exception 'This assignment has changed in the meantime';
  end if;

  update public.ministry_replacement_requests set status = 'claimed', claimed_by = v_me, resolved_at = now() where id = p_id;
  select full_name into v_name from public.profiles where id = v_me;

  perform public._notify_many(array[r.requested_by], 'replacement_response',
    '✅ ' || coalesce(v_name, 'Someone') || ' will replace you / vous remplace',
    r.label || ' — ' || to_char(r.service_date, 'DD/MM/YYYY'),
    v_me, r.department_id, public.notification_dept_link(r.department_id, r.service_date, null), r.tenant_id);
  perform public._notify_many(public._dept_leader_ids(r.department_id, true), 'replacement_response',
    '🔁 ' || coalesce(v_name, 'Someone') || ' replaces ' || coalesce((select full_name from public.profiles where id = r.requested_by), '?')
      || ' / remplace',
    r.label || ' — ' || to_char(r.service_date, 'DD/MM/YYYY'),
    v_me, r.department_id, public.notification_dept_link(r.department_id, r.service_date, null), r.tenant_id);
end;
$$;
grant execute on function public.claim_ministry_replacement(uuid) to authenticated;

create or replace function public.answer_ministry_replacement(p_id uuid, p_action text)
returns void
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  r public.ministry_replacement_requests;
  v_name text;
begin
  select * into r from public.ministry_replacement_requests where id = p_id and tenant_id = public.current_tenant_id() for update;
  if r.id is null or r.status <> 'open' then raise exception 'This request is no longer open'; end if;

  if p_action = 'cancel' then
    if r.requested_by <> auth.uid() and not public.can_write_department(r.department_id) then raise exception 'Not allowed'; end if;
    update public.ministry_replacement_requests set status = 'cancelled', resolved_at = now() where id = p_id;
  elsif p_action = 'refuse' then
    if r.target_id is distinct from auth.uid() then raise exception 'Not allowed'; end if;
    update public.ministry_replacement_requests set status = 'refused', resolved_at = now() where id = p_id;
    select full_name into v_name from public.profiles where id = auth.uid();
    perform public._notify_many(array[r.requested_by], 'replacement_response',
      '❌ ' || coalesce(v_name, 'Someone') || ' can''t replace you / ne peut pas vous remplacer',
      r.label || ' — ' || to_char(r.service_date, 'DD/MM/YYYY') || E'\nAsk someone else or the whole ministry. / Demandez à quelqu''un d''autre.',
      auth.uid(), r.department_id, public.notification_dept_link(r.department_id, r.service_date, null), r.tenant_id);
  else
    raise exception 'Unknown action';
  end if;
end;
$$;
grant execute on function public.answer_ministry_replacement(uuid, text) to authenticated;


-- (Main 204) A prayer request can be given to several people at once.
-- prayer_request_assignees holds everyone a request is given to; each
-- of them sees it (and its "My tasks" entry), gets the alert, and can
-- mark it prayed. prayer_requests.assigned_to stays as the first of
-- them, for older screens.

create table if not exists public.prayer_request_assignees (
  tenant_id uuid not null default public.current_tenant_id() references public.tenants(id) on delete cascade,
  prayer_request_id uuid not null references public.prayer_requests(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  assigned_by uuid references public.profiles(id) on delete set null default auth.uid(),
  assigned_at timestamptz not null default now(),
  primary key (prayer_request_id, user_id)
);
create index if not exists prayer_request_assignees_user_idx on public.prayer_request_assignees (user_id);
alter table public.prayer_request_assignees enable row level security;
create policy tenant_isolation on public.prayer_request_assignees as restrictive for all
  using (tenant_id = (select public.current_tenant_id())) with check (tenant_id = (select public.current_tenant_id()));

create or replace function public.is_prayer_assignee(p_id uuid)
returns boolean
language sql stable
security definer
set search_path to 'public'
as $$
  select exists (select 1 from public.prayer_request_assignees a where a.prayer_request_id = p_id and a.user_id = auth.uid());
$$;
grant execute on function public.is_prayer_assignee(uuid) to authenticated;

create or replace function public._can_dispatch_prayer(p_id uuid)
returns boolean
language sql stable
security definer
set search_path to 'public'
as $$
  select exists (select 1 from public.prayer_requests r where r.id = p_id and (
    public.is_pastoral_team()
    or (not r.is_private and (public.is_church_admin()
        or public.can_manage_department((select id from public.departments where key = 'intercession' and tenant_id = r.tenant_id))))));
$$;

create policy "prayer assignees are visible with their request" on public.prayer_request_assignees
  for select using (user_id = auth.uid() or exists (select 1 from public.prayer_requests r where r.id = prayer_request_id));
grant select on public.prayer_request_assignees to authenticated;

create policy "prayer requests are readable by everyone given them" on public.prayer_requests
  for select using (public.is_prayer_assignee(id));
create policy "prayer requests are updated by everyone given them" on public.prayer_requests
  for update using (public.is_prayer_assignee(id)) with check (true);

create or replace function public._sync_prayer_assigned_to(p_id uuid)
returns void
language sql
security definer
set search_path to 'public'
as $$
  update public.prayer_requests set assigned_to = (
    select a.user_id from public.prayer_request_assignees a where a.prayer_request_id = p_id order by a.assigned_at, a.user_id limit 1)
  where id = p_id;
$$;
revoke all on function public._sync_prayer_assigned_to(uuid) from public, anon, authenticated;

create or replace function public.notify_prayer_assignee()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare r record;
begin
  select is_private, request_text into r from public.prayer_requests where id = new.prayer_request_id;
  perform public._notify_many(array[new.user_id], 'task_assigned',
    '🙏 A prayer request was given to you / Une demande de prière vous a été confiée',
    case when r.is_private then 'Private request / Demande privée' else left(coalesce(r.request_text, ''), 160) end,
    new.assigned_by, null, './?open=my-tasks', new.tenant_id);
  return new;
exception when others then
  raise warning 'notify_prayer_assignee: %', sqlerrm;
  return new;
end;
$$;
drop trigger if exists notify_prayer_assignee on public.prayer_request_assignees;
create trigger notify_prayer_assignee
  after insert on public.prayer_request_assignees
  for each row execute function public.notify_prayer_assignee();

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

  delete from public.prayer_request_assignees where prayer_request_id = p_request_id and not (user_id = any (v_ids));
  insert into public.prayer_request_assignees (prayer_request_id, user_id, assigned_by, tenant_id)
  select p_request_id, x, auth.uid(), r.tenant_id from unnest(v_ids) x
  on conflict do nothing;
  perform public._sync_prayer_assigned_to(p_request_id);
end;
$$;
grant execute on function public.set_prayer_assignees(uuid, uuid[]) to authenticated;

-- Requests already given to one person keep that person (no new alert:
-- the trigger is created above, so disable it for the copy).
alter table public.prayer_request_assignees disable trigger notify_prayer_assignee;
insert into public.prayer_request_assignees (prayer_request_id, user_id, assigned_by, assigned_at, tenant_id)
select id, assigned_to, null, coalesce(updated_at, created_at), tenant_id from public.prayer_requests where assigned_to is not null
on conflict do nothing;
alter table public.prayer_request_assignees enable trigger notify_prayer_assignee;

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

  -- "Given to you" alerts come from prayer_request_assignees (saas 190);
  -- a screen that still sets assigned_to adds that person to the list.
  if new.assigned_to is not null and new.assigned_to is distinct from old.assigned_to then
    insert into public.prayer_request_assignees (prayer_request_id, user_id, assigned_by, tenant_id)
    values (new.id, new.assigned_to, auth.uid(), new.tenant_id) on conflict do nothing;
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


create or replace function public.transfer_task(p_kind text, p_id uuid, p_to uuid, p_note text default null)
returns void
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_me uuid := auth.uid();
  v_tenant uuid := public.current_tenant_id();
  r record;
  v_name text;
begin
  if p_to is null or not exists (select 1 from public.profiles where id = p_to and removed_at is null and tenant_id = v_tenant) then
    raise exception 'Choose an active member';
  end if;
  select full_name into v_name from public.profiles where id = v_me;

  if p_kind = 'prayer' then
    select * into r from public.prayer_requests where id = p_id and tenant_id = v_tenant;
    if r.id is null then raise exception 'Not found'; end if;
    if not (r.assigned_to = v_me or public.is_prayer_assignee(p_id) or public.is_pastoral_team()
            or (not r.is_private
                and public.can_manage_department((select id from public.departments where key = 'intercession' and tenant_id = v_tenant limit 1)))) then
      raise exception 'You cannot transfer this prayer request';
    end if;
    if r.is_private and not exists (select 1 from public.profiles p where p.id = p_to and
        (p.global_role::text in ('super_admin', 'pastor_admin', 'church_secretary') or coalesce(p.can_manage_pastoral_cases, false))) then
      raise exception 'A private prayer request can only be given to the pastoral team';
    end if;
    delete from public.prayer_request_assignees where prayer_request_id = p_id and user_id = v_me;
    insert into public.prayer_request_assignees (prayer_request_id, user_id, assigned_by, tenant_id) values (p_id, p_to, v_me, v_tenant)
    on conflict do nothing;
    perform public._sync_prayer_assigned_to(p_id);
    if coalesce(trim(p_note), '') <> '' then
      update public.prayer_requests
      set admin_note = concat_ws(E'\n', admin_note, coalesce(v_name, '') || ': ' || trim(p_note))
      where id = p_id;
    end if;

  elsif p_kind = 'guest' then
    if not public._can_handle_guest(p_id) then raise exception 'You cannot transfer this visitor'; end if;
    update public.guest_follow_ups set assigned_to = p_to, assigned_at = now(), updated_at = now() where id = p_id;
    if coalesce(trim(p_note), '') <> '' then
      insert into public.guest_follow_up_notes (guest_follow_up_id, author_id, note) values (p_id, v_me, '➡️ ' || trim(p_note));
    end if;

  elsif p_kind = 'visit' then
    select * into r from public.pastoral_visits where id = p_id and tenant_id = v_tenant;
    if r.id is null then raise exception 'Not found'; end if;
    if not (r.assigned_to = v_me or public.is_pastoral_team()) then raise exception 'You cannot transfer this visit'; end if;
    update public.pastoral_visits set assigned_to = p_to, updated_at = now(),
      notes = case when coalesce(trim(p_note), '') = '' then notes else concat_ws(E'\n', notes, coalesce(v_name, '') || ': ' || trim(p_note)) end
    where id = p_id;

  elsif p_kind = 'urgent' then
    if not exists (select 1 from public.urgent_prayer_cases where id = p_id and tenant_id = v_tenant) then raise exception 'Not found'; end if;
    if not (public.can_manage_urgent_prayer_case(p_id) or public.is_urgent_prayer_case_viewer(p_id)) then
      raise exception 'You cannot share this case';
    end if;
    insert into public.urgent_prayer_case_viewers (case_id, user_id, added_by) values (p_id, p_to, v_me)
    on conflict do nothing;

  elsif p_kind = 'assignment' then
    select * into r from public.task_assignments where id = p_id and tenant_id = v_tenant;
    if r.id is null or not (r.assigned_to = v_me or r.assigned_by = v_me) then raise exception 'You cannot transfer this'; end if;
    update public.task_assignments set assigned_to = p_to, assigned_by = v_me, status = 'open', done_at = null,
      note = coalesce(nullif(trim(p_note), ''), note) where id = p_id;

  else
    raise exception 'Unknown kind %', p_kind;
  end if;
end;
$$;


create or replace function public.complete_task(p_kind text, p_id uuid)
returns void
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare v_tenant uuid := public.current_tenant_id();
begin
  if p_kind = 'prayer' then
    update public.prayer_requests set status = 'prayed', handled_by = auth.uid(), handled_at = now()
    where id = p_id and tenant_id = v_tenant and (assigned_to = auth.uid() or public.is_prayer_assignee(p_id) or public.is_pastoral_team());
  elsif p_kind = 'visit' then
    update public.pastoral_visits set status = 'done', visited_on = coalesce(visited_on, current_date), updated_at = now()
    where id = p_id and tenant_id = v_tenant and (assigned_to = auth.uid() or public.is_pastoral_team());
  elsif p_kind = 'guest' then
    if not public._can_handle_guest(p_id) then raise exception 'Not allowed'; end if;
    update public.guest_follow_ups set follow_up_completed_at = now(), follow_up_completed_by = auth.uid(), updated_at = now() where id = p_id;
  elsif p_kind = 'assignment' then
    update public.task_assignments set status = 'done', done_at = now() where id = p_id and tenant_id = v_tenant and assigned_to = auth.uid();
  else
    raise exception 'Unknown kind %', p_kind;
  end if;
  if not found then raise exception 'Not allowed'; end if;
end;
$$;

