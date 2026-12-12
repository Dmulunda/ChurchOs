-- SaaS port of Main sql/188. Schedule reminders: 2 days before AND on
-- the day itself, for every schedule a person can be put on. Every row
-- carries its church's tenant_id (reminder_log and notifications).
--
-- Every morning at 8 AM Toronto (cron send-due-reminders, unchanged),
-- anyone scheduled gets a reminder 2 days before and another the same
-- morning, for:
--   * department shifts         (department_shift_assignments)
--   * choir services            (service_rsvps)
--   * Media & Tech roles        (media_tech_assignments)       new
--   * Ecodim sessions           (ecodem_session_workers)       new
--   * preaching                 (preaching_schedule.preacher_id) new
--   * service moderator         (preaching_schedule.moderator_id) new
-- Pending (not yet confirmed) assignments are reminded too, with a
-- "please confirm" line; declined ones never are.
-- Pastor meetings and events keep their day-before reminder (unchanged).
--
-- reminder_log keeps it to one reminder per assignment per moment:
-- kind 'shift' = 2 days before, 'shift_today' = same day, and so on.
-- Delivery is unchanged: in-app notification, email (reminders default
-- to email ON) and phone push (sql/171).

begin;

alter table public.reminder_log drop constraint if exists reminder_log_kind_check;
alter table public.reminder_log add constraint reminder_log_kind_check check (kind in (
  'shift', 'shift_today', 'choir', 'choir_today', 'media', 'media_today',
  'ecodem', 'ecodem_today', 'preach', 'preach_today', 'moderate', 'moderate_today',
  'meeting', 'event'));

create or replace function public.send_due_reminders()
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_today date := (now() at time zone 'America/Toronto')::date;
  v_count integer := 0;
  v_n integer;
begin
  -- 1) Everything people are scheduled on: 2 days before and the same day.
  with base as (
    select 'shift'::text as k, dsa.id as ref_id, dsa.user_id, ds.date,
           d.name || ' — ' || coalesce(nullif(ds.title, ''), 'Service') as label,
           'You serve'::text as en, 'Vous servez'::text as fr, dsa.status = 'pending' as pending, dsa.tenant_id
    from public.department_shift_assignments dsa
    join public.department_shifts ds on ds.id = dsa.shift_id
    join public.departments d on d.id = ds.department_id
    where dsa.status in ('approved', 'pending')
    union all
    select 'choir', r.id, r.singer_id, sp.date,
           'Choir / Chorale — ' || coalesce(nullif(sp.title, ''), 'Service'),
           'You sing', 'Vous chantez', r.status::text = 'pending', r.tenant_id
    from public.service_rsvps r
    join public.service_plans sp on sp.id = r.service_plan_id
    where r.status::text in ('approved', 'pending')
    union all
    select 'media', m.id, m.user_id, m.date,
           'Media & Tech — ' || initcap(replace(m.role::text, '_', ' ')),
           'You serve', 'Vous servez', m.status = 'pending', m.tenant_id
    from public.media_tech_assignments m
    where m.status in ('approved', 'pending')
    union all
    select 'ecodem', w.id, w.user_id, s.date,
           'Ecodim — ' || coalesce(nullif(s.topic, ''), s.age_group::text),
           'You teach', 'Vous enseignez', w.status = 'pending', w.tenant_id
    from public.ecodem_session_workers w
    join public.ecodem_sessions s on s.id = w.session_id
    where w.status in ('approved', 'pending')
    union all
    select 'preach', ps.id, ps.preacher_id, ps.date,
           'Preaching / Prédication — ' || coalesce(nullif(ps.sermon_theme, ''), 'Service'),
           'You preach', 'Vous prêchez', false, ps.tenant_id
    from public.preaching_schedule ps
    where ps.preacher_id is not null
    union all
    select 'moderate', ps.id, ps.moderator_id, ps.date,
           'Moderator / Modérateur — ' || coalesce(nullif(ps.sermon_theme, ''), 'Service'),
           'You lead the service', 'Vous modérez le culte', ps.moderator_status = 'pending', ps.tenant_id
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
  insert into public.notifications (recipient_id, type, title, body, source_user_id, tenant_id)
  select due.user_id, 'serve_reminder',
         '⏰ ' || case when due.is_today then 'Today / Aujourd''hui — ' else '' end || due.label,
         case when due.is_today
              then due.en || ' today / ' || due.fr || ' aujourd''hui'
              else due.en || ' on ' || to_char(due.date, 'FMDay, FMMonth FMDD')
                   || ' / ' || due.fr || ' le ' || to_char(due.date, 'DD/MM/YYYY')
         end
         || case when due.pending then ' — Please confirm in the app / Veuillez confirmer dans l''application' else '' end,
         null, due.tenant_id
  from due join logged on logged.kind = due.log_kind and logged.ref_id = due.ref_id and logged.user_id = due.user_id;
  get diagnostics v_n = row_count; v_count := v_count + v_n;

  -- 2) Confirmed pastor meetings tomorrow (unchanged).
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

  -- 3) Events tomorrow, for registered members with an account (unchanged).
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
$$;
revoke all on function public.send_due_reminders() from public, anon, authenticated;

update public.assistant_knowledge_base
set content_en = 'The app reminds people automatically every morning at 8 AM: two days before, and again on the day itself, whenever they are scheduled to serve in a department, sing with the choir, serve in Media & Tech, teach in Ecodim, preach or moderate a service. If the assignment is not confirmed yet, the reminder asks them to confirm it. It also reminds both sides the day before a confirmed pastor meeting, and members the day before an event they registered for. Reminders show in the app, are emailed, and arrive as a phone notification if notifications are turned on for that device. Each person can turn reminder emails or in-app reminders off in their notification settings (bell icon → settings).',
    content_fr = 'L''application envoie des rappels automatiquement chaque matin à 8 h : deux jours avant, puis le jour même, chaque fois qu''une personne est programmée pour servir dans un département, chanter avec la chorale, servir aux Médias & Technique, enseigner à l''Ecodim, prêcher ou modérer un culte. Si la programmation n''est pas encore confirmée, le rappel demande de la confirmer. Elle rappelle aussi la veille une rencontre pastorale confirmée (au membre et au pasteur), et la veille d''un événement auquel la personne est inscrite. Les rappels apparaissent dans l''application, sont envoyés par courriel et arrivent comme notification sur le téléphone si les notifications sont activées sur cet appareil. Chacun peut désactiver les rappels par courriel ou dans l''application dans ses paramètres de notification (icône cloche → paramètres).'
where topic = 'Automatic reminders';

commit;

select pg_notify('pgrst', 'reload schema');
