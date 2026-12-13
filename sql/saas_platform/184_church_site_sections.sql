-- 184: ready-made sections of a church's website (the website template).
--
-- Every church's website has the same set of sections: Welcome, Service
-- times, Plan your visit, About, Pastors and leaders, Ministries and
-- Give. The app opens each one filled with sample text; the church's
-- super admin replaces it with the church's own words and clicks Show.
-- Until then the section is hidden from visitors.
--
-- A row exists once the section has been saved. Its content is the
-- section's fields as JSON (heading, text, photo_url, items[...]).
-- A section can be shown only when it was saved and none of the sample
-- text placeholders ("[Your church story ...]") is left in it, so sample
-- text never goes live by mistake (markdown links "[text](url)" are fine).
-- public-portal returns only shown sections. Program, sermons and
-- events stay automatic from the app and are not part of this table.

create table if not exists public.church_site_sections (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null default public.current_tenant_id() references public.tenants(id) on delete cascade,
  key text not null check (key in ('hero', 'times', 'visit', 'about', 'leaders', 'ministries', 'give')),
  content jsonb not null default '{}'::jsonb check (jsonb_typeof(content) = 'object' and length(content::text) <= 40000),
  visible boolean not null default false,
  updated_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, key)
);

create or replace function public.church_site_sections_guard()
returns trigger language plpgsql set search_path = public as $$
begin
  new.updated_at := now();
  new.updated_by := coalesce(auth.uid(), new.updated_by);
  if new.visible then
    if new.content = '{}'::jsonb then
      raise exception 'section_empty' using errcode = '22023';
    end if;
    if new.content::text ~ '\[[^\]\[\n"]{2,120}\](?!\()' then
      raise exception 'section_has_sample_text' using errcode = '22023';
    end if;
  end if;
  return new;
end $$;

drop trigger if exists church_site_sections_guard on public.church_site_sections;
create trigger church_site_sections_guard
  before insert or update on public.church_site_sections
  for each row execute function public.church_site_sections_guard();

alter table public.church_site_sections enable row level security;

drop policy if exists tenant_isolation on public.church_site_sections;
create policy tenant_isolation on public.church_site_sections as restrictive for all
  using (tenant_id = (select public.current_tenant_id()))
  with check (tenant_id = (select public.current_tenant_id()));

drop policy if exists "read shown or admin" on public.church_site_sections;
create policy "read shown or admin" on public.church_site_sections
  for select to authenticated using (visible or public.is_super_admin());

drop policy if exists "super admin writes" on public.church_site_sections;
create policy "super admin writes" on public.church_site_sections
  for all to authenticated using (public.is_super_admin()) with check (public.is_super_admin());

grant select, insert, update, delete on public.church_site_sections to authenticated;
