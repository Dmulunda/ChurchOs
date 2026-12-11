-- SaaS port (Dec 2026): Service flyers (Main sql/179) per church, and the
-- nightly schedule cleanup (Main sql/165 + 178) for every church.
-- Headcounts and attendance are not touched by the cleanup.

create or replace function public.is_media_admin()
returns boolean
language sql stable security definer set search_path to 'public' as $$
  select public.is_super_admin()
    or exists (
      select 1
      from public.department_memberships m
      join public.departments d on d.id = m.department_id
      where m.user_id = auth.uid() and m.status = 'approved'
        and m.role = 'admin' and d.key = 'media_tech' and d.tenant_id = public.current_tenant_id()
    );
$$;

create table if not exists public.service_flyers (
  id              uuid primary key default gen_random_uuid(),
  tenant_id       uuid not null default public.current_tenant_id() references public.tenants(id) on delete cascade,
  service_date    date not null,
  title           text not null check (length(btrim(title)) between 1 and 120),
  notes           text check (notes is null or length(notes) <= 500),
  image_path      text not null,
  source_flyer_id uuid references public.flyers(id) on delete set null,
  sort_order      int not null default 0,
  created_by      uuid references public.profiles(id) on delete set null default auth.uid(),
  created_at      timestamptz not null default now()
);
create index if not exists service_flyers_date_idx on public.service_flyers (tenant_id, service_date, sort_order);
alter table public.service_flyers enable row level security;
drop policy if exists tenant_isolation on public.service_flyers;
create policy tenant_isolation on public.service_flyers as restrictive for all
  using (tenant_id = (select public.current_tenant_id())) with check (tenant_id = (select public.current_tenant_id()));
drop policy if exists "service flyers readable" on public.service_flyers;
create policy "service flyers readable" on public.service_flyers for select to authenticated using (true);
drop policy if exists "media admins manage service flyers" on public.service_flyers;
create policy "media admins manage service flyers" on public.service_flyers for all to authenticated
  using (public.is_media_admin()) with check (public.is_media_admin());
grant select, insert, update, delete on public.service_flyers to authenticated;

create or replace function public.cleanup_old_schedules()
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_cutoff date := ((now() at time zone 'America/Toronto')::date - interval '1 month')::date;
  v jsonb := jsonb_build_object('cutoff', v_cutoff);
  n integer;
begin
  delete from department_shifts where date < v_cutoff;
  get diagnostics n = row_count; v := v || jsonb_build_object('department_shifts', n);
  delete from media_tech_assignments where date < v_cutoff;
  get diagnostics n = row_count; v := v || jsonb_build_object('media_tech_assignments', n);
  delete from ecodem_session_workers w using ecodem_sessions s where s.id = w.session_id and s.date < v_cutoff;
  get diagnostics n = row_count; v := v || jsonb_build_object('ecodem_session_workers', n);
  delete from ecodem_sessions where date < v_cutoff;
  get diagnostics n = row_count; v := v || jsonb_build_object('ecodem_sessions', n);
  delete from preaching_schedule where date < v_cutoff;
  get diagnostics n = row_count; v := v || jsonb_build_object('preaching_schedule', n);
  delete from service_plans where date < v_cutoff;
  get diagnostics n = row_count; v := v || jsonb_build_object('service_plans', n);
  delete from availability where date < v_cutoff;
  get diagnostics n = row_count; v := v || jsonb_build_object('availability', n);
  delete from church_program_dates where date < v_cutoff;
  get diagnostics n = row_count; v := v || jsonb_build_object('church_program_dates', n);
  delete from department_uniforms where date < v_cutoff;
  get diagnostics n = row_count; v := v || jsonb_build_object('department_uniforms', n);
  return v;
end;
$$;
revoke all on function public.cleanup_old_schedules() from public, anon, authenticated;

do $$ begin perform cron.unschedule('cleanup-old-schedules'); exception when others then null; end $$;
select cron.schedule('cleanup-old-schedules', '15 4 * * *', 'select public.cleanup_old_schedules();');

select pg_notify('pgrst', 'reload schema');
