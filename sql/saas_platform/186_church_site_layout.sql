-- 186: website templates. A church's website now has three separate
-- choices, all made by its Super Admin in Change Info -> Website sections:
--   * site_layout (this file): the template, i.e. the page layout and the
--     order of the sections -- welcome, cinematic, minimal, bulletin, bold
--     (js/welcome.js, drawn per template)
--   * site_theme (sql/185): the colours (classic, garden, heritage,
--     modern, joyful)
--   * site_text_size (this file): standard, large or xlarge
-- Content and sections are the same in every template. public-portal
-- returns all three.
alter table public.tenants add column if not exists site_layout text not null default 'welcome'
  check (site_layout in ('welcome', 'cinematic', 'minimal', 'bulletin', 'bold'));
alter table public.tenants add column if not exists site_text_size text not null default 'standard'
  check (site_text_size in ('standard', 'large', 'xlarge'));
