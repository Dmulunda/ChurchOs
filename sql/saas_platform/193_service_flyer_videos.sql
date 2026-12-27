-- saas 193 (Main 207): a service flyer can be a video as well as an image.
-- Videos are kept as uploaded (mp4/webm/mov, up to 200 MB) in the same
-- public 'flyers' bucket; the projection panel loads them into its video bar.
alter table public.service_flyers
  add column if not exists media_type text not null default 'image' check (media_type in ('image', 'video'));
update storage.buckets
set file_size_limit = 209715200,
    allowed_mime_types = array['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'video/mp4', 'video/webm', 'video/quicktime', 'video/x-m4v']
where id = 'flyers';
