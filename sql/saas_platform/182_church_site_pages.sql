-- Church website pages (Dec 2026). Each church's public page
-- (welcome.html?church=<slug>, or www.churchonpoint.com/<slug>) grows
-- into a small website: besides the Home page, the church's Super Admin
-- writes its own pages (About us, Youth, Missions, ...) with a cover
-- photo and formatted text, publishes them, and orders the menu.
--
--   * Only the church's Super Admin (the same people who edit the
--     church's logo, contact details and public link) can add, edit,
--     reorder or delete pages. Members of the church can read them.
--   * The public reads only published pages, through the public-portal
--     function (service role) -- never this table directly.
--   * Photos go in the public tenant-logos bucket under
--     <tenant_id>/site/, which already lets only that church's Super
--     Admin write there.
--   * At most 30 pages per church.

begin;

create table if not exists public.church_site_pages (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null default public.current_tenant_id() references public.tenants(id) on delete cascade,
  slug        text not null check (slug ~ '^[a-z0-9]([a-z0-9-]{0,48}[a-z0-9])?$'),
  title       text not null check (length(btrim(title)) between 1 and 80),
  body        text not null default '' check (length(body) <= 30000),
  cover_url   text check (cover_url is null or cover_url ~ '^https://\S+$'),
  sort_order  int not null default 0,
  published   boolean not null default false,
  created_by  uuid references public.profiles(id) on delete set null default auth.uid(),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (tenant_id, slug)
);
create index if not exists church_site_pages_order_idx on public.church_site_pages (tenant_id, sort_order);

alter table public.church_site_pages enable row level security;

drop policy if exists tenant_isolation on public.church_site_pages;
create policy tenant_isolation on public.church_site_pages as restrictive for all
  using (tenant_id = (select public.current_tenant_id()))
  with check (tenant_id = (select public.current_tenant_id()));

drop policy if exists "members read website pages" on public.church_site_pages;
create policy "members read website pages" on public.church_site_pages for select to authenticated
  using (published or public.is_super_admin());

drop policy if exists "super admin manages website pages" on public.church_site_pages;
create policy "super admin manages website pages" on public.church_site_pages for all to authenticated
  using (public.is_super_admin()) with check (public.is_super_admin());

grant select, insert, update, delete on public.church_site_pages to authenticated;

create or replace function public.church_site_pages_guard()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'INSERT' and (select count(*) from public.church_site_pages where tenant_id = new.tenant_id) >= 30 then
    raise exception 'too_many_pages';
  end if;
  new.updated_at := now();
  return new;
end;
$$;
drop trigger if exists church_site_pages_guard on public.church_site_pages;
create trigger church_site_pages_guard before insert or update on public.church_site_pages
  for each row execute function public.church_site_pages_guard();

commit;

select pg_notify('pgrst', 'reload schema');
