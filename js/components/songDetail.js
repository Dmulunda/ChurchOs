// Song detail view: YouTube player alongside lyrics, plus rehearsal
// audio filtered to the viewer's own voice part. A song with a chord
// chart (songs.chordpro, imported from SongSelect or typed) gets a
// Chords tab (components/songChordChart.js: transpose, capo, print);
// its credits (authors, copyright, CCLI number) show under the title.
import { extractYouTubeId, loadYouTubeIframeAPI } from '../utils/youtube.js';
import { confirmDialog } from './confirmDialog.js';
import { mountChordChart } from './songChordChart.js';
import { t, tn, voicePartLabel } from '../i18n.js';

let playerInstanceCounter = 0;

const PART_TRACK_FIELDS = {
  Soprano: 'audio_soprano_track',
  Alto: 'audio_alto_track',
  Tenor: 'audio_tenor_track',
};

export function renderSongDetail(container, song, { supabase, isAdmin, onBack, onDeleted, onEdit, viewerVoiceParts }) {
  const playerId = `yt-player-${++playerInstanceCounter}`;
  const videoId = extractYouTubeId(song.youtube_url);

  container.innerHTML = `
    <div class="flex items-center justify-between mb-4">
      <button type="button" data-action="back"
              class="text-sm text-indigo-600 hover:text-indigo-800 font-medium">${t('songDetail.back')}</button>
      ${isAdmin ? `
        <div class="flex items-center gap-4">
          <button type="button" data-action="edit"
                  class="text-sm font-medium text-indigo-600 hover:text-indigo-800">${t('songDetail.edit')}</button>
          <button type="button" data-action="delete"
                  class="text-sm font-medium text-rose-600 hover:text-rose-800">${t('songDetail.delete')}</button>
        </div>
      ` : ''}
    </div>

    <div class="flex items-baseline justify-between mb-1">
      <h2 class="text-2xl font-bold">${escapeHtml(song.title)}</h2>
      ${song.key ? `<span class="text-sm text-slate-500">${t('songDetail.key', { key: escapeHtml(song.key) })}</span>` : ''}
    </div>
    <p class="text-xs text-slate-500 mb-4">${escapeHtml([song.authors, song.copyright, song.ccli_number ? `CCLI Song # ${song.ccli_number}` : '', song.tempo ? `${song.tempo} BPM` : '', song.time_signature].filter(Boolean).join(' · '))}</p>
    ${song.chordpro ? `
      <div class="flex gap-1 mb-3" role="tablist">
        <button type="button" role="tab" data-tab="chords" class="h-10 px-4 rounded-lg text-sm font-semibold">${t('chords.tabChords')}</button>
        <button type="button" role="tab" data-tab="lyrics" class="h-10 px-4 rounded-lg text-sm font-semibold">${t('songDetail.lyrics')}</button>
      </div>
      <div data-el="chords-pane" class="bg-white rounded-xl shadow p-5 mb-6"></div>
    ` : ''}

    <div class="grid md:grid-cols-2 gap-6">
      <div>
        ${song.video_track
          ? `<video controls class="aspect-video w-full rounded-xl bg-black" src="${escapeAttr(song.video_track)}"></video>`
          : videoId
            ? `<div class="aspect-video rounded-xl overflow-hidden bg-black" id="${playerId}"></div>`
            : `<div class="aspect-video rounded-xl bg-slate-100 flex items-center justify-center text-slate-400">${t('songDetail.noVideoLinked')}</div>`
        }
        ${song.audio_lead_track ? `
          <div class="mt-4">
            <div class="text-sm font-medium text-slate-600 mb-1">${t('songDetail.leadTrack')}</div>
            <audio controls class="w-full" src="${escapeAttr(song.audio_lead_track)}"></audio>
          </div>
        ` : ''}
        ${renderPartTracks(song, viewerVoiceParts)}
      </div>

      <div class="bg-white rounded-xl shadow p-5 max-h-[32rem] overflow-y-auto" data-el="lyrics-pane">
        <h3 class="text-sm font-semibold text-slate-500 uppercase tracking-wide mb-2">${t('songDetail.lyrics')}</h3>
        <pre class="whitespace-pre-wrap font-sans text-slate-800 leading-relaxed">${
          song.lyrics ? escapeHtml(song.lyrics) : t('songDetail.noLyricsYet')
        }</pre>
      </div>
    </div>
  `;

  container.querySelector('[data-action="back"]').addEventListener('click', onBack);

  if (song.chordpro) {
    mountChordChart(container.querySelector('[data-el="chords-pane"]'), song);
    const showTab = (tab) => {
      container.querySelectorAll('[data-tab]').forEach((b) => {
        const on = b.dataset.tab === tab;
        b.setAttribute('aria-selected', String(on));
        b.className = `h-10 px-4 rounded-lg text-sm font-semibold ${on ? 'bg-indigo-600 text-white' : 'text-slate-600 hover:bg-slate-100'}`;
      });
      container.querySelector('[data-el="chords-pane"]').classList.toggle('hidden', tab !== 'chords');
      container.querySelector('[data-el="lyrics-pane"]').classList.toggle('hidden', tab !== 'lyrics');
    };
    container.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));
    showTab('chords');
  }

  if (isAdmin) {
    container.querySelector('[data-action="edit"]').addEventListener('click', () => onEdit?.());

    container.querySelector('[data-action="delete"]').addEventListener('click', async () => {
      if (!(await confirmDialog({ message: t('songDetail.confirmDelete', { title: song.title }) }))) return;

      const { error } = await supabase.from('songs').delete().eq('id', song.id);
      if (error) {
        window.alert(t('songDetail.deleteFailed', { message: error.message }));
        return;
      }
      onDeleted?.();
    });
  }

  if (videoId && !song.video_track) {
    loadYouTubeIframeAPI().then((YT) => {
      new YT.Player(playerId, {
        videoId,
        playerVars: { rel: 0 },
      });
    });
  }
}

function renderPartTracks(song, viewerVoiceParts) {
  const voiceParts = viewerVoiceParts || [];

  const ownParts = Object.entries(PART_TRACK_FIELDS)
    .filter(([part]) => voiceParts.includes(part))
    .filter(([, field]) => song[field]);

  const otherParts = Object.entries(PART_TRACK_FIELDS)
    .filter(([part]) => !voiceParts.includes(part))
    .filter(([, field]) => song[field]);

  if (ownParts.length === 0 && otherParts.length === 0) return '';

  const ownTrackHtml = ownParts.map(([part, field]) => `
    <div class="mt-4 p-3 rounded-lg bg-indigo-50 border border-indigo-200">
      <div class="text-sm font-medium text-indigo-700 mb-1">${t('songDetail.yourPartTrack', { part: escapeHtml(voicePartLabel(part)) })}</div>
      <audio controls class="w-full" src="${escapeAttr(song[field])}"></audio>
    </div>
  `).join('');

  const otherPartsHtml = otherParts.length > 0 ? `
    <details class="mt-4">
      <summary class="text-sm font-medium text-slate-600 cursor-pointer">${tn('songDetail.otherPartTracks', otherParts.length)}</summary>
      <div class="mt-2 space-y-3">
        ${otherParts.map(([part, field]) => `
          <div>
            <div class="text-sm font-medium text-slate-600 mb-1">${escapeHtml(voicePartLabel(part))}</div>
            <audio controls class="w-full" src="${escapeAttr(song[field])}"></audio>
          </div>
        `).join('')}
      </div>
    </details>
  ` : '';

  return ownTrackHtml + otherPartsHtml;
}

function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
}

function escapeAttr(str) {
  return escapeHtml(str).replace(/"/g, '&quot;');
}
