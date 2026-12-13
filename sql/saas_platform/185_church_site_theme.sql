-- 185: the design of a church's website (the website template's look).
-- Five designs the church's Super Admin picks from in Change Info ->
-- Website sections (js/utils/siteThemes.js): classic, garden, heritage,
-- modern, joyful. Only the look changes (colours, heading font, corners);
-- the content and sections stay the same. public-portal returns it.
alter table public.tenants add column if not exists site_theme text not null default 'classic'
  check (site_theme in ('classic', 'garden', 'heritage', 'modern', 'joyful'));
