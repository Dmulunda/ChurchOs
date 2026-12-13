// "Import from SongSelect": the songbook admin picks one or more files
// downloaded from CCLI SongSelect -- ChordPro chord charts (SongSelect
// saves them as .txt or .chordpro), the "Lyrics" text download, or any
// ChordPro / chords-above-lyrics text file. Each is read in the browser
// (js/utils/chordpro.js) and listed for a check before anything is
// saved: title, key, CCLI number, chords found, and whether the song is
// already in the songbook. A song already there (same CCLI number, else
// same title) gets its chord chart and credits updated; its lyrics are
// only filled if it had none. New songs are added with their lyrics.
// A file without chords (SongSelect's Lyrics download) adds lyrics and
// credits but no chord chart.
// openStarter() shows the same check list for the free public-domain
// hymns that come with ChurchOnPoint (js/data/starterHymns.js), none
// ticked, so a church picks the ones it wants.
import { parseSongFile, toChordPro, toPlainLyrics, hasChords } from '../utils/chordpro.js';
import { STARTER_HYMNS } from '../data/starterHymns.js';
import { t, tn } from '../i18n.js';

const MAX_FILES = 50;
const MAX_BYTES = 200 * 1024;

function esc(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function createSongImportModal({ supabase, onImported }) {
  const root = document.createElement('div');
  root.className = 'fixed inset-0 z-50 hidden items-center justify-center bg-black/50 p-4';
  root.innerHTML = `
    <div class="bg-white rounded-xl shadow-xl w-full max-w-2xl max-h-[90vh] overflow-y-auto p-6" role="dialog" aria-modal="true" aria-labelledby="song-import-title">
      <div class="flex items-center justify-between mb-1">
        <h2 id="song-import-title" class="text-xl font-bold" data-el="heading">${t('songImport.title')}</h2>
        <button type="button" data-action="close" aria-label="${esc(t('common.close'))}" class="text-slate-400 hover:text-slate-600 text-2xl leading-none w-11 h-11">&times;</button>
      </div>
      <p class="text-sm text-slate-500 mb-3" data-el="intro">${t('songImport.intro')}</p>
      <div data-el="starter-tools" class="hidden flex flex-wrap gap-2 mb-2">
        <button type="button" data-pick-all="all" class="h-10 px-3 rounded-lg border border-slate-300 text-sm font-semibold hover:bg-slate-50">${t('songImport.selectAll')}</button>
        <button type="button" data-pick-all="en" class="h-10 px-3 rounded-lg border border-slate-300 text-sm font-semibold hover:bg-slate-50">${t('songImport.selectEnglish')}</button>
        <button type="button" data-pick-all="fr" class="h-10 px-3 rounded-lg border border-slate-300 text-sm font-semibold hover:bg-slate-50">${t('songImport.selectFrench')}</button>
        <button type="button" data-pick-all="none" class="h-10 px-3 rounded-lg text-sm text-slate-600 hover:bg-slate-50">${t('songImport.selectNone')}</button>
      </div>
      <ol data-el="steps" class="text-sm text-slate-600 list-decimal pl-5 space-y-1 mb-4">
        <li>${t('songImport.step1')}</li>
        <li>${t('songImport.step2')}</li>
        <li>${t('songImport.step3')}</li>
      </ol>
      <label class="flex flex-col items-center justify-center gap-1 border-2 border-dashed border-slate-300 rounded-xl p-6 text-center cursor-pointer hover:border-indigo-400 hover:bg-indigo-50/40" data-el="drop">
        <span class="font-semibold text-indigo-700">${t('songImport.choose')}</span>
        <span class="text-xs text-slate-500">${t('songImport.types')}</span>
        <input type="file" multiple accept=".txt,.cho,.chopro,.chordpro,.crd,.pro,text/plain" class="sr-only" data-el="files">
      </label>
      <div data-el="list" class="mt-4"></div>
      <p data-el="status" class="text-sm mt-3" role="status"></p>
      <div class="flex justify-end gap-2 mt-4">
        <button type="button" data-action="close" class="h-11 px-4 rounded-lg text-slate-600 hover:bg-slate-100">${t('common.cancel')}</button>
        <button type="button" data-action="import" disabled class="h-11 px-4 rounded-lg bg-indigo-600 text-white font-semibold hover:bg-indigo-700 disabled:opacity-40">${t('songImport.import')}</button>
      </div>
    </div>`;
  document.body.appendChild(root);

  const listEl = root.querySelector('[data-el="list"]');
  const statusEl = root.querySelector('[data-el="status"]');
  const importBtn = root.querySelector('[data-action="import"]');
  const filesInput = root.querySelector('[data-el="files"]');
  const dropEl = root.querySelector('[data-el="drop"]');
  let items = []; // { file, song, chordpro, lyrics, existing, skip, error }

  root.querySelectorAll('[data-action="close"]').forEach((b) => b.addEventListener('click', close));
  root.addEventListener('click', (e) => { if (e.target === root) close(); });
  filesInput.addEventListener('change', () => readFiles([...filesInput.files]));
  dropEl.addEventListener('dragover', (e) => { e.preventDefault(); dropEl.classList.add('border-indigo-500'); });
  dropEl.addEventListener('dragleave', () => dropEl.classList.remove('border-indigo-500'));
  dropEl.addEventListener('drop', (e) => { e.preventDefault(); dropEl.classList.remove('border-indigo-500'); readFiles([...(e.dataTransfer?.files || [])]); });
  importBtn.addEventListener('click', runImport);
  root.querySelectorAll('[data-pick-all]').forEach((b) => b.addEventListener('click', () => {
    const which = b.dataset.pickAll;
    items.forEach((it) => { if (!it.error) it.skip = which === 'none' ? true : which === 'all' ? false : it.lang !== which; });
    renderList();
  }));

  function setStatus(text, tone = 'info') {
    statusEl.className = `text-sm mt-3 ${tone === 'error' ? 'text-rose-600' : tone === 'ok' ? 'text-emerald-600' : 'text-slate-500'}`;
    statusEl.textContent = text || '';
  }

  async function readFiles(files) {
    if (!files.length) return;
    if (files.length > MAX_FILES) { setStatus(t('songImport.tooMany', { max: MAX_FILES }), 'error'); return; }
    setStatus(t('common.loading'));
    const sources = await Promise.all(files.map(async (file) => {
      if (file.size > MAX_BYTES || /\.(pdf|docx?|jpe?g|png)$/i.test(file.name)) return { name: file.name, error: t('songImport.notText') };
      try { return { name: file.name, text: await file.text() }; } catch (err) { return { name: file.name, error: err.message || t('songImport.notText') }; }
    }));
    await buildItems(sources, true);
  }

  // sources: [{ name, text } | { name, error }] -> the check list.
  async function buildItems(sources, picked) {
    const { data: songs } = await supabase.from('songs').select('id, title, ccli_number, lyrics');
    const all = songs || [];
    items = sources.map((src) => {
      const file = { name: src.name };
      if (src.error) return { file, error: src.error };
      try {
        const song = parseSongFile(src.text);
        if (!song.title) song.title = src.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim();
        const lyrics = toPlainLyrics(song);
        if (!lyrics) return { file, error: t('songImport.noLyrics') };
        const existing = (song.ccli && all.find((s) => s.ccli_number === song.ccli))
          || all.find((s) => (s.title || '').trim().toLowerCase() === song.title.trim().toLowerCase()) || null;
        return { file, song, lang: src.lang, chordpro: hasChords(song) ? toChordPro(song) : null, lyrics, existing, skip: !picked };
      } catch (err) {
        return { file, error: err.message || t('songImport.notText') };
      }
    });
    setStatus('');
    renderList();
  }

  function renderList() {
    const good = items.filter((i) => !i.error);
    listEl.innerHTML = items.length ? `<ul class="divide-y divide-slate-100 border border-slate-200 rounded-lg">
      ${items.map((it, idx) => (it.error
    ? `<li class="px-3 py-2 text-sm"><span class="font-semibold text-slate-700">${esc(it.file.name)}</span> <span class="text-rose-600">· ${esc(it.error)}</span></li>`
    : `<li class="px-3 py-2 flex items-start gap-3">
            <input type="checkbox" data-pick="${idx}" ${it.skip ? '' : 'checked'} class="mt-1.5 w-4 h-4" aria-label="${esc(it.song.title)}">
            <div class="flex-1 min-w-0">
              <p class="font-semibold text-slate-800">${esc(it.song.title)}${it.lang ? ` <span class="ml-1 text-[11px] font-semibold rounded px-1.5 py-0.5 bg-slate-100 text-slate-600">${it.lang.toUpperCase()}</span>` : ''}</p>
              <p class="text-xs text-slate-500">${esc([it.song.key && t('songImport.key', { key: it.song.key }), it.song.ccli && `CCLI ${it.song.ccli}`, it.song.authors || it.song.artist].filter(Boolean).join(' · '))}</p>
              <p class="text-xs mt-0.5 ${hasChords(it.song) ? 'text-emerald-700' : 'text-amber-700'}">${hasChords(it.song) ? t('songImport.withChords') : t('songImport.lyricsOnly')}${it.existing ? ` · <span class="text-indigo-700">${esc(t('songImport.willUpdate', { title: it.existing.title }))}</span>` : ` · ${esc(t('songImport.willAdd'))}`}</p>
            </div>
          </li>`)).join('')}
    </ul>` : '';
    listEl.querySelectorAll('[data-pick]').forEach((c) => c.addEventListener('change', () => { items[Number(c.dataset.pick)].skip = !c.checked; updateButton(); }));
    if (good.length === 0 && items.length) setStatus(t('songImport.nothingReadable'), 'error');
    updateButton();
  }

  function updateButton() {
    const n = items.filter((i) => !i.error && !i.skip).length;
    importBtn.disabled = n === 0;
    importBtn.textContent = n ? tn('songImport.importN', n) : t('songImport.import');
  }

  async function runImport() {
    const todo = items.filter((i) => !i.error && !i.skip);
    if (!todo.length) return;
    importBtn.disabled = true;
    let added = 0; let updated = 0; const failed = [];
    for (const it of todo) {
      setStatus(t('songImport.importing', { title: it.song.title }));
      const fields = {
        ...(it.chordpro ? { chordpro: it.chordpro } : {}),
        ccli_number: /^\d{1,10}$/.test(it.song.ccli || '') ? it.song.ccli : null,
        authors: (it.song.authors || it.song.artist || '').slice(0, 500) || null,
        copyright: (it.song.copyright || '').slice(0, 500) || null,
        tempo: (it.song.tempo || '').slice(0, 20) || null,
        time_signature: (it.song.time || '').slice(0, 10) || null,
      };
      let error;
      if (it.existing) {
        const patch = { ...fields };
        if (it.song.key) patch.key = it.song.key;
        if (!it.existing.lyrics) patch.lyrics = it.lyrics;
        ({ error } = await supabase.from('songs').update(patch).eq('id', it.existing.id));
        if (!error) updated += 1;
      } else {
        ({ error } = await supabase.from('songs').insert({ title: it.song.title.slice(0, 300), key: it.song.key || null, lyrics: it.lyrics, ...fields }));
        if (!error) added += 1;
      }
      if (error) failed.push(`${it.song.title}: ${error.message}`);
    }
    setStatus([t('songImport.done', { added, updated }), ...failed].join(' · '), failed.length ? 'error' : 'ok');
    items = [];
    listEl.innerHTML = '';
    updateButton();
    if (added || updated) onImported?.();
  }

  function showMode(starter) {
    root.querySelector('[data-el="heading"]').textContent = starter ? t('songImport.starterTitle') : t('songImport.title');
    root.querySelector('[data-el="intro"]').textContent = starter ? t('songImport.starterIntro') : t('songImport.intro');
    root.querySelector('[data-el="steps"]').classList.toggle('hidden', starter);
    dropEl.classList.toggle('hidden', starter);
    root.querySelector('[data-el="starter-tools"]').classList.toggle('hidden', !starter);
    items = [];
    listEl.innerHTML = '';
    filesInput.value = '';
    setStatus('');
    updateButton();
    root.classList.remove('hidden');
    root.classList.add('flex');
  }

  function open() { showMode(false); }

  async function openStarter() {
    showMode(true);
    setStatus(t('common.loading'));
    await buildItems(STARTER_HYMNS.map((h) => ({ name: '', text: h.chordpro, lang: h.lang })), false);
  }

  function close() {
    root.classList.add('hidden');
    root.classList.remove('flex');
  }
  return { open, openStarter, root };
}
