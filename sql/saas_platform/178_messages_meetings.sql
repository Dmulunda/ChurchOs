-- SaaS port (Dec 2026): Messages and Meetings — Main's sql/175, 176, 184,
-- 186 and 187 adapted for many churches.
--
-- Every new table has tenant_id (default current_tenant_id()) and the
-- usual restrictive tenant_isolation policy. People can only message,
-- request, group or invite people of their own church. Server-side
-- notifications carry the church explicitly. Phone pushes for new
-- messages go to send-push with the Vault secret offering_cron_secret.
-- Also: the 2-minute "We're live" check (saas 177).

-- ---------- helper: restrictive church isolation ----------
create or replace function public._add_tenant_isolation(p_table text)
returns void language plpgsql as $$
begin
  execute format('drop policy if exists tenant_isolation on public.%I', p_table);
  execute format('create policy tenant_isolation on public.%I as restrictive for all using (tenant_id = (select public.current_tenant_id())) with check (tenant_id = (select public.current_tenant_id()))', p_table);
end;
$$;

-- ---------- attachments, edit/delete, reply on private messages ----------
alter table public.direct_messages alter column body drop not null;
alter table public.direct_messages
  add column if not exists attachment_path text,
  add column if not exists attachment_name text,
  add column if not exists attachment_kind text check (attachment_kind in ('image', 'file', 'audio')),
  add column if not exists attachment_size int,
  add column if not exists edited_at timestamptz,
  add column if not exists deleted_at timestamptz,
  add column if not exists reply_to_id uuid references public.direct_messages(id) on delete set null;
alter table public.direct_messages drop constraint if exists direct_messages_has_content;
alter table public.direct_messages add constraint direct_messages_has_content
  check (coalesce(btrim(body), '') <> '' or attachment_path is not null or deleted_at is not null);

-- ---------- message requests ----------
create table if not exists public.message_requests (
  id           uuid primary key default gen_random_uuid(),
  tenant_id    uuid not null default public.current_tenant_id() references public.tenants(id) on delete cascade,
  requester_id uuid not null references public.profiles (id) on delete cascade,
  recipient_id uuid not null references public.profiles (id) on delete cascade,
  note         text check (char_length(note) <= 300),
  status       text not null default 'pending' check (status in ('pending', 'accepted', 'declined')),
  created_at   timestamptz not null default now(),
  responded_at timestamptz,
  unique (requester_id, recipient_id),
  check (requester_id <> recipient_id)
);
alter table public.message_requests enable row level security;
select public._add_tenant_isolation('message_requests');
drop policy if exists "people see their own requests" on public.message_requests;
create policy "people see their own requests" on public.message_requests
  for select using (requester_id = auth.uid() or recipient_id = auth.uid());

create or replace function public.can_message_user(p_target uuid)
returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select auth.uid() is not null
    and p_target is not null
    and p_target <> auth.uid()
    and exists (select 1 from public.profiles t where t.id = p_target and t.tenant_id = public.current_tenant_id()
                  and t.removed_at is null and not coalesce(t.is_silent, false))
    and (
      public.is_church_leader()
      or coalesce((select can_message_any_member from public.profiles where id = auth.uid()), false)
      or exists (select 1 from public.direct_messages dm
                 where (dm.sender_id = auth.uid() and dm.recipient_id = p_target)
                    or (dm.sender_id = p_target and dm.recipient_id = auth.uid()))
      or exists (select 1 from public.message_requests r
                 where r.status = 'accepted'
                   and ((r.requester_id = auth.uid() and r.recipient_id = p_target)
                     or (r.requester_id = p_target and r.recipient_id = auth.uid())))
    );
$$;
grant execute on function public.can_message_user(uuid) to authenticated;

drop policy if exists "members can message department-mates" on public.direct_messages;
drop policy if exists "people can message who they are allowed to" on public.direct_messages;
create policy "people can message who they are allowed to" on public.direct_messages
  for insert with check (sender_id = auth.uid() and public.can_message_user(recipient_id));

create or replace function public.request_to_message(p_target uuid, p_note text default null)
returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_t uuid := public.current_tenant_id();
  v_status text;
  v_name text;
begin
  if auth.uid() is null or v_t is null or p_target is null or p_target = auth.uid() then raise exception 'invalid'; end if;
  if not exists (select 1 from public.profiles t where t.id = p_target and t.tenant_id = v_t and t.removed_at is null and not coalesce(t.is_silent, false)) then
    raise exception 'invalid';
  end if;
  if public.can_message_user(p_target) then return 'allowed'; end if;

  update public.message_requests set status = 'accepted', responded_at = now()
  where requester_id = p_target and recipient_id = auth.uid() and status = 'pending';
  if found then return 'accepted'; end if;

  select status into v_status from public.message_requests where requester_id = auth.uid() and recipient_id = p_target;
  if v_status = 'pending' then return 'pending'; end if;

  insert into public.message_requests (tenant_id, requester_id, recipient_id, note, status, created_at, responded_at)
  values (v_t, auth.uid(), p_target, nullif(left(btrim(coalesce(p_note, '')), 300), ''), 'pending', now(), null)
  on conflict (requester_id, recipient_id) do update
    set note = excluded.note, status = 'pending', created_at = now(), responded_at = null;

  select full_name into v_name from public.profiles where id = auth.uid();
  insert into public.notifications (tenant_id, recipient_id, type, title, body, source_user_id)
  values (v_t, p_target, 'message_request',
          '💬 ' || coalesce(v_name, '?') || ' — demande de message / message request',
          coalesce(nullif(left(btrim(coalesce(p_note, '')), 200), ''), 'Ouvrez Messages → Demandes / Open Messages → Requests'),
          auth.uid());
  return 'pending';
end;
$$;
grant execute on function public.request_to_message(uuid, text) to authenticated;

create or replace function public.respond_message_request(p_request_id uuid, p_accept boolean)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_req public.message_requests;
  v_name text;
begin
  select * into v_req from public.message_requests where id = p_request_id and recipient_id = auth.uid();
  if v_req.id is null then raise exception 'not found'; end if;
  update public.message_requests
  set status = case when p_accept then 'accepted' else 'declined' end, responded_at = now()
  where id = p_request_id;
  if p_accept then
    select full_name into v_name from public.profiles where id = auth.uid();
    insert into public.notifications (tenant_id, recipient_id, type, title, body, source_user_id)
    values (v_req.tenant_id, v_req.requester_id, 'message_request',
            '✅ ' || coalesce(v_name, '?') || ' a accepté / accepted',
            'Vous pouvez maintenant écrire / You can now send messages', auth.uid());
  end if;
end;
$$;
grant execute on function public.respond_message_request(uuid, boolean) to authenticated;

-- ---------- private groups ----------
create table if not exists public.chat_groups (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null default public.current_tenant_id() references public.tenants(id) on delete cascade,
  name        text not null check (char_length(btrim(name)) between 1 and 80),
  description text check (char_length(description) <= 300),
  created_by  uuid references public.profiles (id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create table if not exists public.chat_group_members (
  group_id     uuid not null references public.chat_groups (id) on delete cascade,
  tenant_id    uuid not null default public.current_tenant_id() references public.tenants(id) on delete cascade,
  user_id      uuid not null references public.profiles (id) on delete cascade,
  role         text not null default 'member' check (role in ('admin', 'member')),
  muted        boolean not null default false,
  last_read_at timestamptz not null default now(),
  added_by     uuid references public.profiles (id) on delete set null,
  joined_at    timestamptz not null default now(),
  primary key (group_id, user_id)
);
create index if not exists chat_group_members_user_idx on public.chat_group_members (user_id);
create table if not exists public.group_messages (
  id              uuid primary key default gen_random_uuid(),
  tenant_id       uuid not null default public.current_tenant_id() references public.tenants(id) on delete cascade,
  group_id        uuid not null references public.chat_groups (id) on delete cascade,
  sender_id       uuid references public.profiles (id) on delete set null,
  body            text,
  attachment_path text,
  attachment_name text,
  attachment_kind text check (attachment_kind in ('image', 'file', 'audio')),
  attachment_size int,
  created_at      timestamptz not null default now(),
  edited_at       timestamptz,
  deleted_at      timestamptz,
  reply_to_id     uuid references public.group_messages(id) on delete set null,
  constraint group_messages_check check (coalesce(btrim(body), '') <> '' or attachment_path is not null or deleted_at is not null)
);
create index if not exists group_messages_group_idx on public.group_messages (group_id, created_at desc);

alter table public.chat_groups enable row level security;
alter table public.chat_group_members enable row level security;
alter table public.group_messages enable row level security;
select public._add_tenant_isolation('chat_groups');
select public._add_tenant_isolation('chat_group_members');
select public._add_tenant_isolation('group_messages');

create or replace function public.is_group_member(p_group uuid)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.chat_group_members where group_id = p_group and user_id = auth.uid());
$$;
create or replace function public.is_group_admin(p_group uuid)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.chat_group_members where group_id = p_group and user_id = auth.uid() and role = 'admin');
$$;
grant execute on function public.is_group_member(uuid) to authenticated;
grant execute on function public.is_group_admin(uuid) to authenticated;

drop policy if exists "members see their groups" on public.chat_groups;
create policy "members see their groups" on public.chat_groups
  for select using (public.is_group_member(id) or public.is_super_admin());
drop policy if exists "admins edit their groups" on public.chat_groups;
create policy "admins edit their groups" on public.chat_groups
  for update using (public.is_group_admin(id)) with check (public.is_group_admin(id));
drop policy if exists "admins delete their groups" on public.chat_groups;
create policy "admins delete their groups" on public.chat_groups
  for delete using (public.is_group_admin(id) or public.is_super_admin());

drop policy if exists "members see fellow members" on public.chat_group_members;
create policy "members see fellow members" on public.chat_group_members
  for select using (public.is_group_member(group_id) or public.is_super_admin());
drop policy if exists "admins add members" on public.chat_group_members;
create policy "admins add members" on public.chat_group_members
  for insert with check (public.is_group_admin(group_id)
    and exists (select 1 from public.profiles p where p.id = user_id and p.tenant_id = public.current_tenant_id()));
drop policy if exists "admins update membership" on public.chat_group_members;
create policy "admins update membership" on public.chat_group_members
  for update using (public.is_group_admin(group_id)) with check (public.is_group_admin(group_id));
drop policy if exists "admins remove members, anyone leaves" on public.chat_group_members;
create policy "admins remove members, anyone leaves" on public.chat_group_members
  for delete using (public.is_group_admin(group_id) or user_id = auth.uid());

drop policy if exists "members read group messages" on public.group_messages;
create policy "members read group messages" on public.group_messages
  for select using (public.is_group_member(group_id) or public.is_super_admin());
drop policy if exists "members write group messages" on public.group_messages;
create policy "members write group messages" on public.group_messages
  for insert with check (sender_id = auth.uid() and public.is_group_member(group_id));
drop policy if exists "senders and admins delete group messages" on public.group_messages;
create policy "senders and admins delete group messages" on public.group_messages
  for delete using (sender_id = auth.uid() or public.is_group_admin(group_id) or public.is_super_admin());

create or replace function public.create_chat_group(p_name text, p_description text, p_member_ids uuid[])
returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_t uuid := public.current_tenant_id();
  v_id uuid;
begin
  if auth.uid() is null or v_t is null then raise exception 'not signed in'; end if;
  if not exists (select 1 from public.profiles where id = auth.uid() and removed_at is null and not coalesce(is_silent, false)) then
    raise exception 'not allowed';
  end if;
  insert into public.chat_groups (tenant_id, name, description, created_by)
  values (v_t, left(btrim(p_name), 80), nullif(left(btrim(coalesce(p_description, '')), 300), ''), auth.uid())
  returning id into v_id;
  insert into public.chat_group_members (group_id, tenant_id, user_id, role, added_by)
  values (v_id, v_t, auth.uid(), 'admin', auth.uid());
  insert into public.chat_group_members (group_id, tenant_id, user_id, role, added_by)
  select v_id, v_t, p.id, 'member', auth.uid()
  from public.profiles p
  where p.id = any (coalesce(p_member_ids, '{}')) and p.id <> auth.uid() and p.tenant_id = v_t
    and p.removed_at is null and not coalesce(p.is_silent, false)
  on conflict do nothing;
  return v_id;
end;
$$;
grant execute on function public.create_chat_group(text, text, uuid[]) to authenticated;

create or replace function public.mark_group_read(p_group uuid)
returns void language sql security definer set search_path = public, pg_temp as $$
  update public.chat_group_members set last_read_at = now() where group_id = p_group and user_id = auth.uid();
$$;
create or replace function public.set_group_muted(p_group uuid, p_muted boolean)
returns void language sql security definer set search_path = public, pg_temp as $$
  update public.chat_group_members set muted = coalesce(p_muted, false) where group_id = p_group and user_id = auth.uid();
$$;
grant execute on function public.mark_group_read(uuid) to authenticated;
grant execute on function public.set_group_muted(uuid, boolean) to authenticated;

create or replace function public.chat_group_keep_admin()
returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not exists (select 1 from public.chat_group_members where group_id = old.group_id) then
    delete from public.chat_groups where id = old.group_id;
  elsif not exists (select 1 from public.chat_group_members where group_id = old.group_id and role = 'admin') then
    update public.chat_group_members set role = 'admin'
    where group_id = old.group_id
      and user_id = (select user_id from public.chat_group_members where group_id = old.group_id order by joined_at limit 1);
  end if;
  return null;
end;
$$;
drop trigger if exists chat_group_keep_admin on public.chat_group_members;
create trigger chat_group_keep_admin after delete or update of role on public.chat_group_members
  for each row execute function public.chat_group_keep_admin();

create or replace function public.my_unread_chat_count()
returns int
language sql stable security definer set search_path = public, pg_temp as $$
  select (
    (select count(*) from public.direct_messages where recipient_id = auth.uid() and read_at is null)
    + (select count(*) from public.group_messages gm
         join public.chat_group_members m on m.group_id = gm.group_id and m.user_id = auth.uid()
        where gm.created_at > m.last_read_at and gm.sender_id is distinct from auth.uid())
    + (select count(*) from public.message_requests where recipient_id = auth.uid() and status = 'pending')
  )::int;
$$;
grant execute on function public.my_unread_chat_count() to authenticated;

-- ---------- attachments bucket ----------
insert into storage.buckets (id, name, public, file_size_limit)
values ('chat-attachments', 'chat-attachments', false, 26214400)
on conflict (id) do update set file_size_limit = excluded.file_size_limit;

drop policy if exists "chat attachments upload own folder" on storage.objects;
create policy "chat attachments upload own folder" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'chat-attachments' and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists "chat attachments read by chat members" on storage.objects;
create policy "chat attachments read by chat members" on storage.objects
  for select to authenticated
  using (bucket_id = 'chat-attachments' and (
    (storage.foldername(name))[1] = auth.uid()::text
    or exists (select 1 from public.direct_messages dm
               where dm.attachment_path = storage.objects.name
                 and (dm.sender_id = auth.uid() or dm.recipient_id = auth.uid()))
    or exists (select 1 from public.group_messages gm
               where gm.attachment_path = storage.objects.name and public.is_group_member(gm.group_id))
  ));
drop policy if exists "chat attachments delete own" on storage.objects;
create policy "chat attachments delete own" on storage.objects
  for delete to authenticated
  using (bucket_id = 'chat-attachments' and (storage.foldername(name))[1] = auth.uid()::text);

-- ---------- phone notifications for new messages ----------
create or replace function public.push_on_chat_message()
returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_secret text;
begin
  select decrypted_secret into v_secret from vault.decrypted_secrets where name = 'offering_cron_secret';
  if v_secret is null then return new; end if;
  perform net.http_post(
    url := 'https://towlqbxvhftzjfrtepsy.supabase.co/functions/v1/send-push',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', v_secret),
    body := jsonb_build_object('kind', case when tg_table_name = 'group_messages' then 'group_message' else 'direct_message' end,
                               'message_id', new.id)
  );
  return new;
end;
$$;
drop trigger if exists push_on_direct_message on public.direct_messages;
create trigger push_on_direct_message after insert on public.direct_messages
  for each row execute function public.push_on_chat_message();
drop trigger if exists push_on_group_message on public.group_messages;
create trigger push_on_group_message after insert on public.group_messages
  for each row execute function public.push_on_chat_message();

-- ---------- edit / delete messages (Main 184) ----------
create or replace function public.edit_chat_message(p_kind text, p_id uuid, p_body text)
returns void language plpgsql security definer set search_path to 'public' as $$
declare
  v_body text := nullif(left(btrim(coalesce(p_body, '')), 4000), '');
  v_n int;
begin
  if p_kind = 'dm' then
    update public.direct_messages set body = v_body, edited_at = now()
      where id = p_id and sender_id = auth.uid() and deleted_at is null
        and (v_body is not null or attachment_path is not null);
  elsif p_kind = 'group' then
    update public.group_messages set body = v_body, edited_at = now()
      where id = p_id and sender_id = auth.uid() and deleted_at is null
        and (v_body is not null or attachment_path is not null);
  else
    raise exception 'BAD_KIND';
  end if;
  get diagnostics v_n = row_count;
  if v_n = 0 then raise exception 'NOT_ALLOWED'; end if;
end;
$$;

create or replace function public.delete_chat_message(p_kind text, p_id uuid)
returns text language plpgsql security definer set search_path to 'public' as $$
declare v_path text;
begin
  if p_kind = 'dm' then
    select attachment_path into v_path from public.direct_messages
      where id = p_id and deleted_at is null and (sender_id = auth.uid() or public.is_super_admin())
        and tenant_id = public.current_tenant_id();
    if not found then raise exception 'NOT_ALLOWED'; end if;
    update public.direct_messages
      set body = null, attachment_path = null, attachment_name = null, attachment_kind = null, attachment_size = null, deleted_at = now()
      where id = p_id;
  elsif p_kind = 'group' then
    select attachment_path into v_path from public.group_messages gm
      where gm.id = p_id and gm.deleted_at is null and gm.tenant_id = public.current_tenant_id()
        and (gm.sender_id = auth.uid() or public.is_group_admin(gm.group_id) or public.is_super_admin());
    if not found then raise exception 'NOT_ALLOWED'; end if;
    update public.group_messages
      set body = null, attachment_path = null, attachment_name = null, attachment_kind = null, attachment_size = null, deleted_at = now()
      where id = p_id;
  else
    raise exception 'BAD_KIND';
  end if;
  return v_path;
end;
$$;
grant execute on function public.edit_chat_message(text, uuid, text) to authenticated;
grant execute on function public.delete_chat_message(text, uuid) to authenticated;

-- ---------- delete a whole conversation (Main 186) ----------
create table if not exists public.chat_clears (
  tenant_id  uuid not null default public.current_tenant_id() references public.tenants(id) on delete cascade,
  user_id    uuid not null references public.profiles(id) on delete cascade,
  conv_key   text not null check (conv_key ~ '^(dm|group):[0-9a-f-]{36}$'),
  cleared_at timestamptz not null default now(),
  primary key (user_id, conv_key)
);
alter table public.chat_clears enable row level security;
select public._add_tenant_isolation('chat_clears');
drop policy if exists "own chat clears" on public.chat_clears;
create policy "own chat clears" on public.chat_clears for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
grant select, insert, update, delete on public.chat_clears to authenticated;

create or replace function public.clear_chat(p_kind text, p_id uuid, p_delete_mine boolean default false)
returns text[]
language plpgsql security definer set search_path to 'public' as $$
declare
  v_me uuid := auth.uid();
  v_t uuid := public.current_tenant_id();
  v_paths text[] := '{}';
begin
  if v_me is null or v_t is null then raise exception 'NOT_ALLOWED'; end if;
  if p_kind not in ('dm', 'group') then raise exception 'BAD_KIND'; end if;
  if p_kind = 'group' and not public.is_group_member(p_id) then raise exception 'NOT_ALLOWED'; end if;

  insert into public.chat_clears (tenant_id, user_id, conv_key, cleared_at)
  values (v_t, v_me, p_kind || ':' || p_id, now())
  on conflict (user_id, conv_key) do update set cleared_at = excluded.cleared_at;

  if p_kind = 'dm' then
    update public.direct_messages set read_at = now()
      where recipient_id = v_me and sender_id = p_id and read_at is null;
  else
    update public.chat_group_members set last_read_at = now() where group_id = p_id and user_id = v_me;
  end if;

  if p_delete_mine then
    if p_kind = 'dm' then
      select coalesce(array_agg(attachment_path) filter (where attachment_path is not null), '{}') into v_paths
        from public.direct_messages where sender_id = v_me and recipient_id = p_id and deleted_at is null;
      update public.direct_messages
        set body = null, attachment_path = null, attachment_name = null, attachment_kind = null, attachment_size = null, deleted_at = now()
        where sender_id = v_me and recipient_id = p_id and deleted_at is null;
    else
      select coalesce(array_agg(attachment_path) filter (where attachment_path is not null), '{}') into v_paths
        from public.group_messages where sender_id = v_me and group_id = p_id and deleted_at is null;
      update public.group_messages
        set body = null, attachment_path = null, attachment_name = null, attachment_kind = null, attachment_size = null, deleted_at = now()
        where sender_id = v_me and group_id = p_id and deleted_at is null;
    end if;
  end if;
  return v_paths;
end;
$$;
grant execute on function public.clear_chat(text, uuid, boolean) to authenticated;

-- ---------- emoji reactions (Main 187) ----------
create or replace function public.can_see_chat_message(p_kind text, p_message_id uuid)
returns boolean language sql stable security definer set search_path to 'public' as $$
  select case p_kind
    when 'dm' then exists (select 1 from public.direct_messages m
                           where m.id = p_message_id and (m.sender_id = auth.uid() or m.recipient_id = auth.uid()))
    when 'group' then exists (select 1 from public.group_messages m
                              where m.id = p_message_id and public.is_group_member(m.group_id))
    else false end;
$$;

create table if not exists public.chat_reactions (
  tenant_id  uuid not null default public.current_tenant_id() references public.tenants(id) on delete cascade,
  kind       text not null check (kind in ('dm', 'group')),
  message_id uuid not null,
  user_id    uuid not null references public.profiles(id) on delete cascade default auth.uid(),
  emoji      text not null check (emoji in ('👍', '❤️', '😂', '😮', '😢', '🙏')),
  created_at timestamptz not null default now(),
  primary key (kind, message_id, user_id)
);
create index if not exists chat_reactions_message_idx on public.chat_reactions (message_id);
alter table public.chat_reactions enable row level security;
select public._add_tenant_isolation('chat_reactions');
drop policy if exists "see reactions on visible messages" on public.chat_reactions;
create policy "see reactions on visible messages" on public.chat_reactions for select to authenticated
  using (public.can_see_chat_message(kind, message_id));
drop policy if exists "react on visible messages" on public.chat_reactions;
create policy "react on visible messages" on public.chat_reactions for insert to authenticated
  with check (user_id = auth.uid() and public.can_see_chat_message(kind, message_id));
drop policy if exists "change own reaction" on public.chat_reactions;
create policy "change own reaction" on public.chat_reactions for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid() and public.can_see_chat_message(kind, message_id));
drop policy if exists "remove own reaction" on public.chat_reactions;
create policy "remove own reaction" on public.chat_reactions for delete to authenticated
  using (user_id = auth.uid());
grant select, insert, update, delete on public.chat_reactions to authenticated;

create or replace function public.chat_reactions_cleanup()
returns trigger language plpgsql security definer set search_path to 'public' as $$
begin
  delete from public.chat_reactions where message_id = old.id;
  return old;
end;
$$;
drop trigger if exists chat_reactions_cleanup_dm on public.direct_messages;
create trigger chat_reactions_cleanup_dm after delete on public.direct_messages for each row execute function public.chat_reactions_cleanup();
drop trigger if exists chat_reactions_cleanup_group on public.group_messages;
create trigger chat_reactions_cleanup_group after delete on public.group_messages for each row execute function public.chat_reactions_cleanup();
alter table public.chat_reactions replica identity full;

-- ---------- meetings (Main 176) ----------
create table if not exists public.meetings (
  id                    uuid primary key default gen_random_uuid(),
  tenant_id             uuid not null default public.current_tenant_id() references public.tenants(id) on delete cascade,
  title                 text not null check (char_length(btrim(title)) between 1 and 120),
  description           text check (char_length(description) <= 2000),
  starts_at             timestamptz not null,
  duration_minutes      int not null default 60 check (duration_minutes between 5 and 720),
  location_kind         text not null default 'online' check (location_kind in ('online', 'link', 'in_person')),
  external_link         text check (external_link is null or external_link ~* '^https://'),
  place                 text check (char_length(place) <= 200),
  room_name             text not null default ('cop-' || encode(extensions.gen_random_bytes(9), 'hex')),
  created_by            uuid references public.profiles (id) on delete set null,
  created_at            timestamptz not null default now(),
  cancelled_at          timestamptz,
  reminder_day_sent_at  timestamptz,
  reminder_soon_sent_at timestamptz
);
create index if not exists meetings_starts_idx on public.meetings (starts_at);

create table if not exists public.meeting_invitees (
  meeting_id   uuid not null references public.meetings (id) on delete cascade,
  tenant_id    uuid not null default public.current_tenant_id() references public.tenants(id) on delete cascade,
  user_id      uuid not null references public.profiles (id) on delete cascade,
  role         text not null default 'participant' check (role in ('host', 'participant')),
  response     text not null default 'pending' check (response in ('pending', 'yes', 'maybe', 'no')),
  responded_at timestamptz,
  invited_via  text,
  primary key (meeting_id, user_id)
);
create index if not exists meeting_invitees_user_idx on public.meeting_invitees (user_id);

alter table public.meetings enable row level security;
alter table public.meeting_invitees enable row level security;
select public._add_tenant_isolation('meetings');
select public._add_tenant_isolation('meeting_invitees');

create or replace function public.is_meeting_invitee(p_meeting uuid)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.meeting_invitees where meeting_id = p_meeting and user_id = auth.uid());
$$;
create or replace function public.is_meeting_host(p_meeting uuid)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.meeting_invitees where meeting_id = p_meeting and user_id = auth.uid() and role = 'host');
$$;
grant execute on function public.is_meeting_invitee(uuid) to authenticated;
grant execute on function public.is_meeting_host(uuid) to authenticated;

drop policy if exists "invitees see meetings" on public.meetings;
create policy "invitees see meetings" on public.meetings
  for select using (public.is_meeting_invitee(id) or public.is_super_admin());
drop policy if exists "hosts change meetings" on public.meetings;
create policy "hosts change meetings" on public.meetings
  for update using (public.is_meeting_host(id)) with check (public.is_meeting_host(id));
drop policy if exists "invitees see the invitation list" on public.meeting_invitees;
create policy "invitees see the invitation list" on public.meeting_invitees
  for select using (public.is_meeting_invitee(meeting_id) or public.is_super_admin());

create or replace function public._meeting_when(p_ts timestamptz)
returns text language sql immutable as $$
  select to_char(p_ts at time zone 'America/Toronto', 'DD/MM/YYYY HH24:MI');
$$;

create or replace function public._notify_meeting(p_meeting uuid, p_type text, p_title text, p_body text, p_only uuid[] default null)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  insert into public.notifications (tenant_id, recipient_id, type, title, body, source_user_id)
  select i.tenant_id, i.user_id, p_type::public.notification_type, p_title, p_body, auth.uid()
  from public.meeting_invitees i
  where i.meeting_id = p_meeting
    and i.response <> 'no'
    and i.user_id is distinct from auth.uid()
    and (p_only is null or i.user_id = any (p_only));
end;
$$;
revoke all on function public._notify_meeting(uuid, text, text, text, uuid[]) from public, anon, authenticated;

create or replace function public._add_meeting_invitees(p_meeting uuid, p_people uuid[], p_departments uuid[], p_groups uuid[])
returns uuid[] language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_t uuid := (select tenant_id from public.meetings where id = p_meeting);
  v_leader boolean := public.is_church_leader();
  v_bad uuid;
  v_added uuid[];
begin
  if v_t is null or v_t is distinct from public.current_tenant_id() then raise exception 'not_allowed'; end if;

  select d into v_bad from unnest(coalesce(p_departments, '{}')) d
  where not exists (select 1 from public.departments x where x.id = d and x.tenant_id = v_t)
     or not (public.is_pastoral_team() or exists (
       select 1 from public.department_memberships dm
       where dm.user_id = auth.uid() and dm.department_id = d and dm.status = 'approved' and dm.role in ('admin', 'secretary')))
  limit 1;
  if v_bad is not null then raise exception 'not_allowed_department'; end if;

  select g into v_bad from unnest(coalesce(p_groups, '{}')) g where not public.is_group_member(g) limit 1;
  if v_bad is not null then raise exception 'not_allowed_group'; end if;

  if not v_leader then
    select p into v_bad from unnest(coalesce(p_people, '{}')) p where p <> auth.uid() and not public.can_message_user(p) limit 1;
    if v_bad is not null then raise exception 'not_allowed_person'; end if;
  end if;

  with wanted as (
    select unnest(coalesce(p_people, '{}')) as user_id, 'person'::text as via
    union all
    select dm.user_id, 'department' from public.department_memberships dm
      where dm.department_id = any (coalesce(p_departments, '{}')) and dm.status = 'approved'
    union all
    select gm.user_id, 'group' from public.chat_group_members gm
      where gm.group_id = any (coalesce(p_groups, '{}'))
  ), ins as (
    insert into public.meeting_invitees (meeting_id, tenant_id, user_id, role, invited_via)
    select distinct on (w.user_id) p_meeting, v_t, w.user_id, 'participant', w.via
    from wanted w
    join public.profiles p on p.id = w.user_id
    where p.tenant_id = v_t and p.removed_at is null and not coalesce(p.is_silent, false)
    on conflict do nothing
    returning user_id
  )
  select coalesce(array_agg(user_id), '{}') into v_added from ins;
  return v_added;
end;
$$;
revoke all on function public._add_meeting_invitees(uuid, uuid[], uuid[], uuid[]) from public, anon, authenticated;

create or replace function public.create_meeting(
  p_title text, p_description text, p_starts_at timestamptz, p_duration int,
  p_kind text, p_link text, p_place text,
  p_people uuid[], p_departments uuid[], p_groups uuid[])
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_t uuid := public.current_tenant_id();
  v_id uuid;
  v_name text;
  v_added uuid[];
begin
  if auth.uid() is null or v_t is null then raise exception 'not signed in'; end if;
  if not exists (select 1 from public.profiles where id = auth.uid() and removed_at is null and not coalesce(is_silent, false)) then
    raise exception 'not allowed';
  end if;
  if p_starts_at < now() - interval '1 hour' then raise exception 'starts_in_past'; end if;

  insert into public.meetings (tenant_id, title, description, starts_at, duration_minutes, location_kind, external_link, place, created_by)
  values (v_t, left(btrim(p_title), 120), nullif(left(btrim(coalesce(p_description, '')), 2000), ''), p_starts_at,
          coalesce(p_duration, 60), coalesce(p_kind, 'online'),
          case when p_kind = 'link' then nullif(btrim(coalesce(p_link, '')), '') end,
          case when p_kind = 'in_person' then nullif(left(btrim(coalesce(p_place, '')), 200), '') end,
          auth.uid())
  returning id into v_id;

  insert into public.meeting_invitees (meeting_id, tenant_id, user_id, role, response, responded_at, invited_via)
  values (v_id, v_t, auth.uid(), 'host', 'yes', now(), 'organizer');

  v_added := public._add_meeting_invitees(v_id, p_people, p_departments, p_groups);

  select full_name into v_name from public.profiles where id = auth.uid();
  perform public._notify_meeting(v_id, 'meeting_invite',
    '📅 ' || left(btrim(p_title), 100),
    public._meeting_when(p_starts_at) || ' — invitation de / from ' || coalesce(v_name, '?') || '. Répondez / Reply: Messages → Réunions / Meetings',
    v_added);
  return v_id;
end;
$$;
grant execute on function public.create_meeting(text, text, timestamptz, int, text, text, text, uuid[], uuid[], uuid[]) to authenticated;

create or replace function public.add_meeting_invitees(p_meeting uuid, p_people uuid[], p_departments uuid[], p_groups uuid[])
returns int language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_m public.meetings;
  v_added uuid[];
begin
  if not public.is_meeting_host(p_meeting) then raise exception 'not_host'; end if;
  select * into v_m from public.meetings where id = p_meeting;
  if v_m.cancelled_at is not null then raise exception 'cancelled'; end if;
  v_added := public._add_meeting_invitees(p_meeting, p_people, p_departments, p_groups);
  perform public._notify_meeting(p_meeting, 'meeting_invite', '📅 ' || v_m.title,
    public._meeting_when(v_m.starts_at) || ' — vous êtes invité(e) / you are invited. Messages → Réunions / Meetings', v_added);
  return coalesce(array_length(v_added, 1), 0);
end;
$$;
grant execute on function public.add_meeting_invitees(uuid, uuid[], uuid[], uuid[]) to authenticated;

create or replace function public.respond_meeting(p_meeting uuid, p_response text)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if p_response not in ('yes', 'maybe', 'no') then raise exception 'invalid'; end if;
  update public.meeting_invitees set response = p_response, responded_at = now()
  where meeting_id = p_meeting and user_id = auth.uid();
  if not found then raise exception 'not invited'; end if;
end;
$$;
grant execute on function public.respond_meeting(uuid, text) to authenticated;

create or replace function public.set_meeting_role(p_meeting uuid, p_user uuid, p_role text)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.is_meeting_host(p_meeting) then raise exception 'not_host'; end if;
  if p_role not in ('host', 'participant') then raise exception 'invalid'; end if;
  if p_user = (select created_by from public.meetings where id = p_meeting) then raise exception 'organizer_stays_host'; end if;
  update public.meeting_invitees set role = p_role where meeting_id = p_meeting and user_id = p_user;
end;
$$;
grant execute on function public.set_meeting_role(uuid, uuid, text) to authenticated;

create or replace function public.cancel_meeting(p_meeting uuid)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_m public.meetings;
begin
  if not public.is_meeting_host(p_meeting) then raise exception 'not_host'; end if;
  update public.meetings set cancelled_at = now() where id = p_meeting and cancelled_at is null returning * into v_m;
  if v_m.id is null then return; end if;
  perform public._notify_meeting(p_meeting, 'meeting_invite', '❌ Annulée / Cancelled: ' || v_m.title,
    public._meeting_when(v_m.starts_at));
end;
$$;
grant execute on function public.cancel_meeting(uuid) to authenticated;

create or replace function public.meetings_before_update()
returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  new.created_by := old.created_by;
  new.room_name := old.room_name;
  new.created_at := old.created_at;
  new.tenant_id := old.tenant_id;
  if current_user not in ('postgres', 'service_role', 'supabase_admin') then
    new.cancelled_at := old.cancelled_at;
    if new.starts_at is distinct from old.starts_at then
      new.reminder_day_sent_at := null;
      new.reminder_soon_sent_at := null;
    else
      new.reminder_day_sent_at := old.reminder_day_sent_at;
      new.reminder_soon_sent_at := old.reminder_soon_sent_at;
    end if;
  end if;
  if new.location_kind <> 'link' then new.external_link := null; end if;
  if new.location_kind <> 'in_person' then new.place := null; end if;
  return new;
end;
$$;
drop trigger if exists meetings_before_update on public.meetings;
create trigger meetings_before_update before update on public.meetings
  for each row execute function public.meetings_before_update();

create or replace function public.meetings_after_update()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.cancelled_at is null and new.starts_at is distinct from old.starts_at then
    perform public._notify_meeting(new.id, 'meeting_invite', '🕒 Nouvel horaire / New time: ' || new.title,
      public._meeting_when(new.starts_at));
  end if;
  return null;
end;
$$;
drop trigger if exists meetings_after_update on public.meetings;
create trigger meetings_after_update after update of starts_at on public.meetings
  for each row execute function public.meetings_after_update();

create or replace function public.send_meeting_reminders()
returns int language plpgsql security definer set search_path = public, pg_temp as $$
declare
  r record;
  v_n int := 0;
begin
  for r in
    select * from public.meetings
    where cancelled_at is null and reminder_day_sent_at is null
      and starts_at > now() + interval '2 hours' and starts_at <= now() + interval '24 hours'
  loop
    insert into public.notifications (tenant_id, recipient_id, type, title, body)
    select r.tenant_id, i.user_id, 'meeting_starting', '📅 Demain / Tomorrow: ' || r.title, public._meeting_when(r.starts_at)
    from public.meeting_invitees i where i.meeting_id = r.id and i.response <> 'no';
    update public.meetings set reminder_day_sent_at = now() where id = r.id;
    v_n := v_n + 1;
  end loop;
  for r in
    select * from public.meetings
    where cancelled_at is null and reminder_soon_sent_at is null
      and starts_at > now() - interval '5 minutes' and starts_at <= now() + interval '15 minutes'
  loop
    insert into public.notifications (tenant_id, recipient_id, type, title, body)
    select r.tenant_id, i.user_id, 'meeting_starting', '⏰ Bientôt / Starting soon: ' || r.title,
           public._meeting_when(r.starts_at) || ' — Messages → Réunions / Meetings → Rejoindre / Join'
    from public.meeting_invitees i where i.meeting_id = r.id and i.response <> 'no';
    update public.meetings set reminder_soon_sent_at = now() where id = r.id;
    v_n := v_n + 1;
  end loop;
  return v_n;
end;
$$;
revoke all on function public.send_meeting_reminders() from public, anon, authenticated;

do $$ begin perform cron.unschedule('send-meeting-reminders'); exception when others then null; end $$;
select cron.schedule('send-meeting-reminders', '*/5 * * * *', 'select public.send_meeting_reminders();');

-- ---------- realtime ----------
do $$
declare t text;
begin
  foreach t in array array['direct_messages', 'group_messages', 'message_requests', 'chat_group_members', 'chat_reactions'] loop
    if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;

-- ---------- "We're live" check every 2 minutes (saas 177) ----------
do $$ begin perform cron.unschedule('check-live-status'); exception when others then null; end $$;
select cron.schedule('check-live-status', '*/2 * * * *', $cron$
  select net.http_post(
    url := 'https://towlqbxvhftzjfrtepsy.supabase.co/functions/v1/live-status',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InRvd2xxYnh2aGZ0empmcnRlcHN5Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODkwNzY2NjIsImV4cCI6MjEwNDY1MjY2Mn0.k3tlKMNNlpd-TGcd5hnyDfSzNcdmy8QLKiRYKkOEa-c',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'offering_cron_secret')),
    body := '{"all": true}'::jsonb,
    timeout_milliseconds := 60000);
$cron$);

drop function public._add_tenant_isolation(text);
select pg_notify('pgrst', 'reload schema');
