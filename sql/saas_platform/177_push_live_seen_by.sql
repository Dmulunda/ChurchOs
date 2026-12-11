-- SaaS port (Dec 2026): phone pushes for every notification, "We're live"
-- per church, and "Seen by" — Main's sql/171–174 adapted for many churches.
--
-- Push: VAPID keys in Vault (vapid_public_key / vapid_private_key, set
-- separately), read by send-push through get_vapid_keys(); the cron
-- secret stays offering_cron_secret (check_cron_secret()).
-- We're live: live-status checks every church with a YouTube link every
-- 2 minutes (cron) and announce_live_stream() alerts that church only.
-- Seen by: content_views per church (tenant_isolation like every table).
-- Run first: 177a_notification_types (new enum values).

begin;

-- ---------- push plumbing ----------
create or replace function public.get_vapid_keys()
returns table (public_key text, private_key text)
language sql stable security definer set search_path = public, vault, pg_temp as $$
  select (select decrypted_secret from vault.decrypted_secrets where name = 'vapid_public_key'),
         (select decrypted_secret from vault.decrypted_secrets where name = 'vapid_private_key');
$$;
revoke all on function public.get_vapid_keys() from public, anon, authenticated;
grant execute on function public.get_vapid_keys() to service_role;

create or replace function public.check_cron_secret(p_secret text)
returns boolean
language sql stable security definer set search_path = public, vault, pg_temp as $$
  select coalesce(p_secret <> '' and p_secret = (select decrypted_secret from vault.decrypted_secrets where name = 'offering_cron_secret'), false);
$$;
revoke all on function public.check_cron_secret(text) from public, anon, authenticated;
grant execute on function public.check_cron_secret(text) to service_role;

-- Every notification (not only reminders) also goes to the phone, unless
-- the person turned that kind off (bell -> settings). Broadcasts have
-- their own push path.
create or replace function public.notify_email_on_notification()
returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_pref_email boolean;
  v_pref_in_app boolean;
  v_is_reminder boolean := new.type in ('serve_reminder', 'meeting_reminder', 'event_reminder');
  v_secret text;
begin
  select np.email, np.in_app into v_pref_email, v_pref_in_app
  from public.notification_preferences np
  where np.user_id = new.recipient_id and np.notification_type = new.type;

  select decrypted_secret into v_secret from vault.decrypted_secrets where name = 'offering_cron_secret';
  if v_secret is null then return new; end if;

  if coalesce(v_pref_email, v_is_reminder) then
    perform net.http_post(
      url := 'https://towlqbxvhftzjfrtepsy.supabase.co/functions/v1/send-notification-email',
      headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', v_secret),
      body := jsonb_build_object('notification_id', new.id)
    );
  end if;

  if new.type <> 'broadcast' and coalesce(v_pref_in_app, true) then
    perform net.http_post(
      url := 'https://towlqbxvhftzjfrtepsy.supabase.co/functions/v1/send-push',
      headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', v_secret),
      body := jsonb_build_object('kind', 'notification', 'notification_id', new.id)
    );
  end if;
  return new;
end;
$$;

do $$
begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'notifications') then
    alter publication supabase_realtime add table public.notifications;
  end if;
end $$;

-- ---------- We're live ----------
create table if not exists public.live_announcements (
  tenant_id    uuid not null references public.tenants(id) on delete cascade,
  video_id     text not null,
  title        text,
  announced_at timestamptz not null default now(),
  primary key (tenant_id, video_id)
);
alter table public.live_announcements enable row level security;
-- No policies: only the service role (live-status) reads or writes it.

create or replace function public.announce_live_stream(p_tenant uuid, p_video_id text, p_title text)
returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_title text := nullif(btrim(coalesce(p_title, '')), '');
begin
  if p_tenant is null or p_video_id is null or p_video_id !~ '^[A-Za-z0-9_-]{11}$' then return false; end if;
  insert into public.live_announcements (tenant_id, video_id, title) values (p_tenant, p_video_id, v_title)
  on conflict do nothing;
  if not found then return false; end if; -- already announced
  insert into public.notifications (tenant_id, recipient_id, type, title, body)
  select p_tenant, p.id, 'live_started', '🔴 En direct maintenant / Live now',
         coalesce(left(v_title, 140) || ' — ', '') || 'Rejoignez-nous / Join us'
  from public.profiles p
  where p.tenant_id = p_tenant and p.removed_at is null and not coalesce(p.is_silent, false)
    and not exists (select 1 from public.notification_preferences np
                    where np.user_id = p.id and np.notification_type = 'live_started' and np.in_app = false);
  return true;
end;
$$;
revoke all on function public.announce_live_stream(uuid, text, text) from public, anon, authenticated;
grant execute on function public.announce_live_stream(uuid, text, text) to service_role;

-- The check-live-status cron (every 2 minutes) is scheduled in 178.

-- ---------- Seen by ----------
create table if not exists public.content_views (
  tenant_id    uuid not null default public.current_tenant_id() references public.tenants(id) on delete cascade,
  content_type text not null check (content_type in ('announcement', 'document', 'program')),
  content_id   uuid not null,
  user_id      uuid not null references public.profiles (id) on delete cascade,
  viewed_at    timestamptz not null default now(),
  primary key (content_type, content_id, user_id)
);
create index if not exists content_views_content_idx on public.content_views (content_type, content_id);
alter table public.content_views enable row level security;
drop policy if exists tenant_isolation on public.content_views;
create policy tenant_isolation on public.content_views as restrictive for all
  using (tenant_id = (select public.current_tenant_id())) with check (tenant_id = (select public.current_tenant_id()));
drop policy if exists "people see their own views" on public.content_views;
create policy "people see their own views" on public.content_views for select using (user_id = auth.uid());

create or replace function public.mark_content_seen(p_type text, p_ids uuid[])
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_t uuid := public.current_tenant_id();
begin
  if auth.uid() is null or v_t is null or p_ids is null or array_length(p_ids, 1) is null then return; end if;
  if p_type = 'announcement' then
    insert into public.content_views (tenant_id, content_type, content_id, user_id)
    select v_t, 'announcement', a.id, auth.uid() from public.department_announcements a
    where a.id = any (p_ids) and a.tenant_id = v_t and public.can_read_department(a.department_id)
    on conflict do nothing;
  elsif p_type = 'document' then
    insert into public.content_views (tenant_id, content_type, content_id, user_id)
    select v_t, 'document', d.id, auth.uid() from public.church_documents d
    where d.id = any (p_ids) and d.tenant_id = v_t and public.can_read_church_document(d)
    on conflict do nothing;
  elsif p_type = 'program' then
    insert into public.content_views (tenant_id, content_type, content_id, user_id)
    select v_t, 'program', c.id, auth.uid() from public.church_programs c
    where c.id = any (p_ids) and c.tenant_id = v_t
    on conflict do nothing;
  end if;
end;
$$;
revoke all on function public.mark_content_seen(text, uuid[]) from public, anon;
grant execute on function public.mark_content_seen(text, uuid[]) to authenticated;

create or replace function public.can_report_content(p_type text, p_id uuid)
returns boolean
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_t uuid := public.current_tenant_id();
  v_creator uuid;
  v_dept uuid;
  v_tenant uuid;
begin
  if auth.uid() is null or v_t is null then return false; end if;
  if p_type = 'announcement' then
    select created_by, department_id, tenant_id into v_creator, v_dept, v_tenant from public.department_announcements where id = p_id;
  elsif p_type = 'document' then
    select created_by, department_id, tenant_id into v_creator, v_dept, v_tenant from public.church_documents where id = p_id;
  elsif p_type = 'program' then
    select created_by, tenant_id into v_creator, v_tenant from public.church_programs where id = p_id;
  else
    return false;
  end if;
  if v_tenant is distinct from v_t then return false; end if;
  if public.is_pastoral_team() or v_creator = auth.uid() then return true; end if;
  if p_type = 'announcement' then
    return exists (select 1 from public.department_memberships dm
      where dm.user_id = auth.uid() and dm.department_id = v_dept and dm.status = 'approved' and dm.role in ('admin', 'secretary'));
  elsif p_type = 'document' then
    return public.can_manage_church_document(v_dept);
  else
    return public.can_write_department((select id from public.departments where key = 'church_program' and tenant_id = v_t));
  end if;
end;
$$;

create or replace function public._content_audience(p_type text, p_id uuid)
returns table (user_id uuid)
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_t uuid := public.current_tenant_id();
  v_dept uuid;
  v_vis text;
begin
  if p_type = 'announcement' then
    select department_id into v_dept from public.department_announcements where id = p_id and tenant_id = v_t;
    return query
      select distinct dm.user_id from public.department_memberships dm
      join public.profiles p on p.id = dm.user_id
      where dm.department_id = v_dept and dm.status = 'approved' and p.tenant_id = v_t
        and p.removed_at is null and not coalesce(p.is_silent, false);
  elsif p_type = 'document' then
    select department_id, visibility into v_dept, v_vis from public.church_documents where id = p_id and tenant_id = v_t;
    if v_vis = 'department' then
      return query
        select distinct dm.user_id from public.department_memberships dm
        join public.profiles p on p.id = dm.user_id
        where dm.department_id = v_dept and dm.status = 'approved' and p.tenant_id = v_t
          and p.removed_at is null and not coalesce(p.is_silent, false);
    elsif v_vis = 'leaders' then
      return query
        select p.id from public.profiles p
        where p.tenant_id = v_t and p.removed_at is null and not coalesce(p.is_silent, false)
          and (p.global_role in ('super_admin', 'pastor_admin', 'church_secretary')
               or coalesce(p.can_manage_pastoral_cases, false)
               or exists (select 1 from public.department_memberships dm
                          where dm.user_id = p.id and dm.status = 'approved' and dm.role in ('admin', 'secretary')));
    elsif v_vis is not null then
      return query
        select p.id from public.profiles p
        where p.tenant_id = v_t and p.removed_at is null and not coalesce(p.is_silent, false);
    end if;
  elsif p_type = 'program' then
    return query
      select p.id from public.profiles p
      where p.tenant_id = v_t and p.removed_at is null and not coalesce(p.is_silent, false);
  end if;
end;
$$;
revoke all on function public._content_audience(text, uuid) from public, anon, authenticated;

create or replace function public.content_seen_counts(p_type text, p_ids uuid[])
returns table (content_id uuid, seen int, audience int)
language sql stable security definer set search_path = public, pg_temp as $$
  select x.id,
         (select count(*)::int from public._content_audience(p_type, x.id) a
            join public.content_views v on v.content_type = p_type and v.content_id = x.id and v.user_id = a.user_id),
         (select count(*)::int from public._content_audience(p_type, x.id))
  from unnest(p_ids) as x(id)
  where public.can_report_content(p_type, x.id);
$$;
grant execute on function public.content_seen_counts(text, uuid[]) to authenticated;

create or replace function public.content_seen_report(p_type text, p_id uuid)
returns table (user_id uuid, full_name text, viewed_at timestamptz)
language sql stable security definer set search_path = public, pg_temp as $$
  select a.user_id, p.full_name, v.viewed_at
  from public._content_audience(p_type, p_id) a
  join public.profiles p on p.id = a.user_id
  left join public.content_views v on v.content_type = p_type and v.content_id = p_id and v.user_id = a.user_id
  where public.can_report_content(p_type, p_id)
  order by v.viewed_at desc nulls last, p.full_name;
$$;
grant execute on function public.content_seen_report(text, uuid) to authenticated;

commit;
select pg_notify('pgrst', 'reload schema');
