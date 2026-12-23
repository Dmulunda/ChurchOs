-- saas 189: ported from Main 196 (surveys), 199 and 200, many-church
-- version: anonymous surveys, photos + condition for inventory and
-- supplies, documents on department announcements, department settings,
-- the Leader role (admin rights; Intercession Leaders keep prayer
-- requests), and "My tasks" (anything given to someone, transferable).
-- Files are stored under the church's own folder (<tenant id>/...).
-- Needs saas 188 + 188a.

-- ---------------------------------------------------------------- surveys
create table if not exists public.surveys (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null default public.current_tenant_id() references public.tenants(id) on delete cascade,
  title text not null check (char_length(title) between 1 and 200),
  description text check (char_length(description) <= 2000),
  department_id uuid references public.departments(id) on delete cascade,
  status text not null default 'draft' check (status in ('draft', 'open', 'closed')),
  closes_at timestamptz,
  created_by uuid references public.profiles(id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  opened_at timestamptz
);

create table if not exists public.survey_questions (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null default public.current_tenant_id() references public.tenants(id) on delete cascade,
  survey_id uuid not null references public.surveys(id) on delete cascade,
  position integer not null default 0,
  kind text not null check (kind in ('rating', 'choice', 'multi', 'yesno', 'text')),
  label text not null check (char_length(label) between 1 and 500),
  options text[] not null default '{}',
  required boolean not null default true
);
create index if not exists survey_questions_survey_idx on public.survey_questions (survey_id, position);

-- No user column: answers are never linked to who gave them.
create table if not exists public.survey_responses (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  survey_id uuid not null references public.surveys(id) on delete cascade,
  submitted_on date not null default current_date
);
create index if not exists survey_responses_survey_idx on public.survey_responses (survey_id);

create table if not exists public.survey_answers (
  response_id uuid not null references public.survey_responses(id) on delete cascade,
  question_id uuid not null references public.survey_questions(id) on delete cascade,
  num integer,
  txt text check (char_length(txt) <= 2000),
  choices text[],
  primary key (response_id, question_id)
);

create table if not exists public.survey_participants (
  survey_id uuid not null references public.surveys(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  primary key (survey_id, user_id)
);

alter table public.surveys enable row level security;
alter table public.survey_questions enable row level security;
alter table public.survey_responses enable row level security;
alter table public.survey_answers enable row level security;
alter table public.survey_participants enable row level security;

create policy tenant_isolation on public.surveys as restrictive for all
  using (tenant_id = (select public.current_tenant_id())) with check (tenant_id = (select public.current_tenant_id()));
create policy tenant_isolation on public.survey_questions as restrictive for all
  using (tenant_id = (select public.current_tenant_id())) with check (tenant_id = (select public.current_tenant_id()));

create or replace function public.can_manage_survey_scope(p_department_id uuid)
returns boolean
language sql stable
security definer
set search_path to 'public'
as $$
  select public.is_pastoral_team() or public.is_super_admin()
         or (p_department_id is not null and public.can_manage_department(p_department_id));
$$;

create or replace function public.in_survey_audience(p_survey uuid)
returns boolean
language sql stable
security definer
set search_path to 'public'
as $$
  select exists (
    select 1 from public.surveys s
    join public.profiles p on p.id = auth.uid() and p.removed_at is null and p.tenant_id = s.tenant_id
    where s.id = p_survey
      and (s.department_id is null
           or exists (select 1 from public.department_memberships dm
                      where dm.user_id = auth.uid() and dm.department_id = s.department_id and dm.status = 'approved')));
$$;

grant execute on function public.can_manage_survey_scope(uuid) to authenticated;
grant execute on function public.in_survey_audience(uuid) to authenticated;

create policy "surveys visible to their audience and managers" on public.surveys
  for select using (public.can_manage_survey_scope(department_id)
                    or (status in ('open', 'closed') and public.in_survey_audience(id)));
create policy "surveys created by managers" on public.surveys
  for insert with check (public.can_manage_survey_scope(department_id) and status = 'draft');
create policy "surveys edited by managers" on public.surveys
  for update using (public.can_manage_survey_scope(department_id))
  with check (public.can_manage_survey_scope(department_id));
create policy "surveys deleted by managers" on public.surveys
  for delete using (public.can_manage_survey_scope(department_id));

create policy "survey questions visible with their survey" on public.survey_questions
  for select using (exists (select 1 from public.surveys s where s.id = survey_id));
create policy "survey questions edited while draft" on public.survey_questions
  for all using (exists (select 1 from public.surveys s where s.id = survey_id and s.status = 'draft'
                         and public.can_manage_survey_scope(s.department_id)))
  with check (exists (select 1 from public.surveys s where s.id = survey_id and s.status = 'draft'
                      and public.can_manage_survey_scope(s.department_id)));

create policy "own survey participation" on public.survey_participants
  for select using (user_id = auth.uid());

create or replace function public.submit_survey(p_survey uuid, p_answers jsonb)
returns void
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  s public.surveys;
  q record;
  v jsonb;
  v_response uuid;
  v_txt text;
  v_num integer;
  v_choices text[];
begin
  select * into s from public.surveys where id = p_survey and tenant_id = public.current_tenant_id();
  if s.id is null or s.status <> 'open' then raise exception 'This survey is not open'; end if;
  if s.closes_at is not null and now() > s.closes_at then raise exception 'This survey is closed'; end if;
  if not public.in_survey_audience(p_survey) then raise exception 'This survey is not for you'; end if;
  if exists (select 1 from public.survey_participants where survey_id = p_survey and user_id = auth.uid()) then
    raise exception 'You already answered this survey';
  end if;

  insert into public.survey_participants (survey_id, user_id) values (p_survey, auth.uid());
  insert into public.survey_responses (tenant_id, survey_id, submitted_on)
  values (s.tenant_id, p_survey, (now() at time zone 'America/Toronto')::date)
  returning id into v_response;

  for q in select * from public.survey_questions where survey_id = p_survey order by position loop
    v := p_answers -> q.id::text;
    v_txt := null; v_num := null; v_choices := null;
    if v is null or v = 'null'::jsonb or (jsonb_typeof(v) = 'string' and trim(v #>> '{}') = '')
       or (jsonb_typeof(v) = 'array' and jsonb_array_length(v) = 0) then
      if q.required then raise exception 'Please answer: %', q.label; end if;
      continue;
    end if;
    if q.kind = 'rating' then
      v_num := (v #>> '{}')::integer;
      if v_num < 1 or v_num > 5 then raise exception 'Rating must be 1 to 5'; end if;
    elsif q.kind = 'yesno' then
      v_txt := v #>> '{}';
      if v_txt not in ('yes', 'no') then raise exception 'Answer yes or no'; end if;
    elsif q.kind = 'choice' then
      v_txt := v #>> '{}';
      if not (v_txt = any (q.options)) then raise exception 'Unknown choice'; end if;
    elsif q.kind = 'multi' then
      select array_agg(x) into v_choices from jsonb_array_elements_text(v) x;
      if not (v_choices <@ q.options) then raise exception 'Unknown choice'; end if;
    else
      v_txt := left(trim(v #>> '{}'), 2000);
    end if;
    insert into public.survey_answers (response_id, question_id, num, txt, choices)
    values (v_response, q.id, v_num, v_txt, v_choices);
  end loop;
end;
$$;

create or replace function public.survey_results(p_survey uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  s public.surveys;
  v_n integer;
  v_audience integer;
  v_questions jsonb;
begin
  select * into s from public.surveys where id = p_survey and tenant_id = public.current_tenant_id();
  if s.id is null or not public.can_manage_survey_scope(s.department_id) then
    raise exception 'You cannot see these results';
  end if;
  select count(*) into v_n from public.survey_responses where survey_id = p_survey;
  select count(*) into v_audience from public.profiles p
  where p.removed_at is null and p.tenant_id = s.tenant_id
    and (s.department_id is null or exists (select 1 from public.department_memberships dm
         where dm.user_id = p.id and dm.department_id = s.department_id and dm.status = 'approved'));

  if v_n < 3 then
    return jsonb_build_object('responses', v_n, 'audience', v_audience, 'hidden', true);
  end if;

  select jsonb_agg(jsonb_build_object(
           'id', q.id, 'kind', q.kind, 'label', q.label, 'options', to_jsonb(q.options),
           'answered', (select count(*) from public.survey_answers a where a.question_id = q.id),
           'average', (select round(avg(a.num)::numeric, 2) from public.survey_answers a where a.question_id = q.id and a.num is not null),
           'counts', case
             when q.kind = 'rating' then (select jsonb_object_agg(k::text, (select count(*) from public.survey_answers a where a.question_id = q.id and a.num = k)) from generate_series(1, 5) k)
             when q.kind = 'yesno' then jsonb_build_object(
               'yes', (select count(*) from public.survey_answers a where a.question_id = q.id and a.txt = 'yes'),
               'no', (select count(*) from public.survey_answers a where a.question_id = q.id and a.txt = 'no'))
             when q.kind = 'choice' then (select jsonb_object_agg(o, (select count(*) from public.survey_answers a where a.question_id = q.id and a.txt = o)) from unnest(q.options) o)
             when q.kind = 'multi' then (select jsonb_object_agg(o, (select count(*) from public.survey_answers a where a.question_id = q.id and o = any (a.choices))) from unnest(q.options) o)
             end,
           'texts', case when q.kind = 'text' then
             (select coalesce(jsonb_agg(x.txt), '[]'::jsonb) from (select a.txt from public.survey_answers a where a.question_id = q.id and a.txt is not null order by random()) x) end
         ) order by q.position)
  into v_questions
  from public.survey_questions q where q.survey_id = p_survey;

  return jsonb_build_object('responses', v_n, 'audience', v_audience, 'hidden', false, 'questions', coalesce(v_questions, '[]'::jsonb));
end;
$$;

create or replace function public.survey_participation(p_survey uuid)
returns jsonb
language sql stable
security definer
set search_path to 'public'
as $$
  select case when public.can_manage_survey_scope(s.department_id) then
    jsonb_build_object(
      'responses', (select count(*) from public.survey_participants sp where sp.survey_id = s.id),
      'audience', (select count(*) from public.profiles p where p.removed_at is null and p.tenant_id = s.tenant_id
                   and (s.department_id is null or exists (select 1 from public.department_memberships dm
                        where dm.user_id = p.id and dm.department_id = s.department_id and dm.status = 'approved'))))
  end
  from public.surveys s where s.id = p_survey and s.tenant_id = public.current_tenant_id();
$$;

create or replace function public.open_survey(p_survey uuid)
returns integer
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  s public.surveys;
  v_dept_name text;
  v_ids uuid[];
begin
  select * into s from public.surveys where id = p_survey and tenant_id = public.current_tenant_id();
  if s.id is null or not public.can_manage_survey_scope(s.department_id) then raise exception 'Not allowed'; end if;
  if s.status <> 'draft' then raise exception 'Only a draft can be opened'; end if;
  if not exists (select 1 from public.survey_questions where survey_id = p_survey) then raise exception 'Add at least one question'; end if;

  update public.surveys set status = 'open', opened_at = now() where id = p_survey;

  select name into v_dept_name from public.departments where id = s.department_id;
  select coalesce(array_agg(p.id), '{}') into v_ids from public.profiles p
  where p.removed_at is null and p.tenant_id = s.tenant_id
    and (s.department_id is null or exists (select 1 from public.department_memberships dm
         where dm.user_id = p.id and dm.department_id = s.department_id and dm.status = 'approved'));

  return public._notify_many(v_ids, 'survey',
    '📝 ' || coalesce(v_dept_name || ' · ', '') || 'Anonymous survey / Sondage anonyme: ' || s.title,
    'Your answers are anonymous: nobody can see who answered what. / Vos réponses sont anonymes : personne ne peut voir qui a répondu quoi.'
      || coalesce(E'\nUntil / Jusqu''au ' || to_char(s.closes_at at time zone 'America/Toronto', 'DD/MM/YYYY'), ''),
    null, s.department_id, './?open=surveys&focus=' || s.id, s.tenant_id);
end;
$$;

grant execute on function public.submit_survey(uuid, jsonb) to authenticated;
grant execute on function public.survey_results(uuid) to authenticated;
grant execute on function public.survey_participation(uuid) to authenticated;
grant execute on function public.open_survey(uuid) to authenticated;

grant select, insert, update, delete on public.surveys to authenticated;
grant select, insert, update, delete on public.survey_questions to authenticated;
grant select on public.survey_participants to authenticated;
revoke all on public.survey_responses from anon, authenticated;
revoke all on public.survey_answers from anon, authenticated;

-- ---------------------------------------------------------------- photos
alter table public.equipment_items add column if not exists photo_path text;
alter table public.department_supplies
  add column if not exists photo_path text,
  add column if not exists condition text not null default 'good'
    check (condition in ('new', 'good', 'worn', 'damaged', 'expired'));

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('inventory-photos', 'inventory-photos', true, 10485760, array['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'])
on conflict (id) do nothing;

create policy "members upload inventory photos to their church folder" on storage.objects
  for insert to authenticated with check (bucket_id = 'inventory-photos'
    and (storage.foldername(name))[1] = (select public.current_tenant_id())::text);
create policy "uploaders change inventory photos" on storage.objects
  for update to authenticated using (bucket_id = 'inventory-photos' and owner = auth.uid());
create policy "uploaders or leaders remove inventory photos" on storage.objects
  for delete to authenticated using (bucket_id = 'inventory-photos'
    and (storage.foldername(name))[1] = (select public.current_tenant_id())::text
    and (owner = auth.uid() or public.is_pastoral_team() or public.is_any_department_admin()));

-- ---------------------------------------------------------------- announcement documents
alter table public.department_announcements
  add column if not exists attachment_path text,
  add column if not exists attachment_name text;

insert into storage.buckets (id, name, public, file_size_limit)
values ('announcement-files', 'announcement-files', false, 26214400)
on conflict (id) do nothing;

create policy "posters upload announcement files to their church folder" on storage.objects
  for insert to authenticated with check (bucket_id = 'announcement-files'
    and (storage.foldername(name))[1] = (select public.current_tenant_id())::text);
create policy "readers open announcement files" on storage.objects
  for select to authenticated using (bucket_id = 'announcement-files' and (
    owner = auth.uid()
    or exists (select 1 from public.department_announcements a where a.attachment_path = storage.objects.name)));
create policy "uploaders remove announcement files" on storage.objects
  for delete to authenticated using (bucket_id = 'announcement-files'
    and (owner = auth.uid() or ((storage.foldername(name))[1] = (select public.current_tenant_id())::text and public.is_super_admin())));

-- ---------------------------------------------------------------- department settings
create or replace function public.set_department_settings(
  p_department_id uuid, p_name_en text, p_name_fr text, p_meeting_link text, p_is_public_calendar boolean)
returns void
language plpgsql
security definer
set search_path to 'public'
as $$
declare v_key text; v_tenant uuid;
begin
  select key, tenant_id into v_key, v_tenant from public.departments where id = p_department_id;
  if v_key is null or v_tenant is distinct from public.current_tenant_id() then raise exception 'Department not found'; end if;
  if not (public.is_super_admin() or public.can_write_department(p_department_id)) then
    raise exception 'Only this department''s admins can change its settings';
  end if;
  if p_meeting_link is not null and p_meeting_link <> '' and p_meeting_link !~* '^https?://' then
    raise exception 'The meeting link must start with https://';
  end if;

  update public.departments
  set meeting_link = nullif(trim(p_meeting_link), ''),
      is_public_calendar = coalesce(p_is_public_calendar, is_public_calendar)
  where id = p_department_id;

  if coalesce(trim(p_name_en), '') <> '' or coalesce(trim(p_name_fr), '') <> '' then
    insert into public.menu_labels (tenant_id, key, label_en, label_fr, updated_by, updated_at)
    values (v_tenant, 'department.' || v_key, left(trim(coalesce(nullif(trim(p_name_en), ''), p_name_fr)), 80),
            left(trim(coalesce(nullif(trim(p_name_fr), ''), p_name_en)), 80), auth.uid(), now())
    on conflict (tenant_id, key) do update set label_en = excluded.label_en, label_fr = excluded.label_fr,
      updated_by = excluded.updated_by, updated_at = excluded.updated_at;
  end if;
end;
$$;
grant execute on function public.set_department_settings(uuid, text, text, text, boolean) to authenticated;

-- ---------------------------------------------------------------- Leader role
alter table public.department_memberships
  add column if not exists hide_sensitive boolean not null default false;

-- ---------------------------------------------------------------- My tasks
create table if not exists public.task_assignments (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null default public.current_tenant_id() references public.tenants(id) on delete cascade,
  kind text not null check (kind in ('document', 'other')),
  ref_id uuid,
  title text not null check (char_length(title) between 1 and 200),
  note text check (char_length(note) <= 1000),
  assigned_to uuid not null references public.profiles(id) on delete cascade,
  assigned_by uuid references public.profiles(id) on delete set null default auth.uid(),
  status text not null default 'open' check (status in ('open', 'done')),
  created_at timestamptz not null default now(),
  done_at timestamptz
);
create index if not exists task_assignments_to_idx on public.task_assignments (assigned_to, status);
alter table public.task_assignments enable row level security;

create policy tenant_isolation on public.task_assignments as restrictive for all
  using (tenant_id = (select public.current_tenant_id())) with check (tenant_id = (select public.current_tenant_id()));
create policy "own task assignments" on public.task_assignments
  for select using (assigned_to = auth.uid() or assigned_by = auth.uid() or public.is_pastoral_team());
create policy "task assignments are given by the sender" on public.task_assignments
  for insert with check (assigned_by = auth.uid()
    and exists (select 1 from public.profiles p where p.id = assigned_to and p.tenant_id = (select public.current_tenant_id())));
create policy "task assignments are updated by either side" on public.task_assignments
  for update using (assigned_to = auth.uid() or assigned_by = auth.uid())
  with check (assigned_to is not null);
grant select, insert, update on public.task_assignments to authenticated;

create policy "documents given to me are readable" on public.church_documents
  for select using (exists (select 1 from public.task_assignments a
    where a.kind = 'document' and a.ref_id = church_documents.id and a.assigned_to = auth.uid()));
create policy "files of documents given to me are readable" on storage.objects
  for select to authenticated using (bucket_id = 'church-documents' and exists (
    select 1 from public.church_documents d join public.task_assignments a on a.kind = 'document' and a.ref_id = d.id
    where d.file_path = storage.objects.name and a.assigned_to = auth.uid()));

create policy "prayer requests are readable by the person given them" on public.prayer_requests
  for select using (assigned_to = auth.uid());
create policy "prayer requests are updated by the person given them" on public.prayer_requests
  for update using (assigned_to = auth.uid()) with check (true);

create or replace function public.task_assigned_notify()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
begin
  if tg_op = 'UPDATE' and new.assigned_to is not distinct from old.assigned_to then return new; end if;
  perform public._notify_many(array[new.assigned_to], 'task_assigned',
    '📌 ' || new.title, coalesce(new.note, 'Given to you / Confié à vous'),
    auth.uid(), null, './?open=my-tasks', new.tenant_id);
  return new;
exception when others then
  raise warning 'task_assigned_notify: %', sqlerrm;
  return new;
end;
$$;
create trigger task_assigned_notify
  after insert or update of assigned_to on public.task_assignments
  for each row execute function public.task_assigned_notify();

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
    if not (r.assigned_to = v_me or public.is_pastoral_team()
            or (not r.is_private
                and public.can_manage_department((select id from public.departments where key = 'intercession' and tenant_id = v_tenant limit 1)))) then
      raise exception 'You cannot transfer this prayer request';
    end if;
    if r.is_private and not exists (select 1 from public.profiles p where p.id = p_to and
        (p.global_role::text in ('super_admin', 'pastor_admin', 'church_secretary') or coalesce(p.can_manage_pastoral_cases, false))) then
      raise exception 'A private prayer request can only be given to the pastoral team';
    end if;
    update public.prayer_requests set assigned_to = p_to,
      admin_note = case when coalesce(trim(p_note), '') = '' then admin_note
                        else concat_ws(E'\n', admin_note, coalesce(v_name, '') || ': ' || trim(p_note)) end
    where id = p_id;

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
grant execute on function public.transfer_task(text, uuid, uuid, text) to authenticated;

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
    where id = p_id and tenant_id = v_tenant and (assigned_to = auth.uid() or public.is_pastoral_team());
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
grant execute on function public.complete_task(text, uuid) to authenticated;
