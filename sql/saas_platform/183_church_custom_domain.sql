-- 183: a church's own web address (e.g. www.gracechurch.ca) shows the
-- same church website as www.churchonpoint.com/<slug>.
--
-- How it works:
--   * The church's super admin saves its domain here (tenants.custom_domain,
--     through the "Website" section of the church settings).
--   * The church points that domain at ChurchOnPoint with one DNS record
--     (CNAME www -> sites.churchonpoint.com). ChurchOnPoint's Cloudflare
--     front (cloudflare/church-domains/) serves the normal site files on it.
--   * The page sees it is not on churchonpoint.com and asks public-portal
--     for the church by domain (body.domain), not by slug.
--
-- Stored without "www." and lower case, so www.gracechurch.ca and
-- gracechurch.ca are the same church. One domain belongs to one church.

alter table public.tenants add column if not exists custom_domain text;

create or replace function public.normalize_church_domain(p text)
returns text language sql immutable as $$
  select nullif(
    regexp_replace(
      regexp_replace(
        regexp_replace(lower(btrim(coalesce(p, ''))), '^[a-z]+://', ''),  -- scheme
        '[/?#:].*$', ''),                                                    -- path, port
      '^www\.', ''),
    '')
$$;

create or replace function public.tenants_custom_domain_normalize()
returns trigger language plpgsql set search_path = public as $$
begin
  new.custom_domain := public.normalize_church_domain(new.custom_domain);
  if new.custom_domain is not null then
    if new.custom_domain !~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$'
       or length(new.custom_domain) > 200 then
      raise exception 'invalid_domain' using errcode = '22023';
    end if;
    if new.custom_domain ~ '(^|\.)(churchonpoint\.com|github\.io|supabase\.co)$' then
      raise exception 'reserved_domain' using errcode = '22023';
    end if;
  end if;
  return new;
end $$;

drop trigger if exists tenants_custom_domain_normalize on public.tenants;
create trigger tenants_custom_domain_normalize
  before insert or update of custom_domain on public.tenants
  for each row execute function public.tenants_custom_domain_normalize();

create unique index if not exists tenants_custom_domain_key
  on public.tenants (custom_domain) where custom_domain is not null and deleted_at is null;

-- The church's slug for its own domain, for the public pages (prayer,
-- give, register, ...) whose functions take the slug. Public: a church's
-- slug and domain are already public (its web address).
create or replace function public.get_church_slug_by_domain(p_domain text)
returns text language sql stable security definer set search_path = public as $$
  select slug from public.tenants
  where custom_domain = public.normalize_church_domain(p_domain) and deleted_at is null
  limit 1
$$;
revoke all on function public.get_church_slug_by_domain(text) from public;
grant execute on function public.get_church_slug_by_domain(text) to anon, authenticated;
