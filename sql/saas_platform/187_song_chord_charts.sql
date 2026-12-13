-- 187 (saas): songbook chord charts and SongSelect import.
-- Chord charts and SongSelect import for the songbook. A song can now
-- keep its chord chart as ChordPro text (chords in [brackets] inside the
-- lyrics, {comment: Verse 1} section names) plus the credits CCLI asks
-- churches to show. Filled by importing files downloaded from CCLI
-- SongSelect (ChordPro or Lyrics download) or typed by hand
-- (js/utils/chordpro.js, components/songImportModal.js). songs.lyrics
-- stays the plain text used for projection and singers.
alter table public.songs add column if not exists chordpro text check (chordpro is null or length(chordpro) <= 60000);
alter table public.songs add column if not exists ccli_number text check (ccli_number is null or ccli_number ~ '^[0-9]{1,10}$');
alter table public.songs add column if not exists authors text check (authors is null or length(authors) <= 500);
alter table public.songs add column if not exists copyright text check (copyright is null or length(copyright) <= 500);
alter table public.songs add column if not exists tempo text check (tempo is null or length(tempo) <= 20);
alter table public.songs add column if not exists time_signature text check (time_signature is null or length(time_signature) <= 10);
create index if not exists songs_ccli_number_idx on public.songs (ccli_number) where ccli_number is not null;
