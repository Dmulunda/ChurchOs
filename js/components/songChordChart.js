// Chord chart view of a song (songs.chordpro, see js/utils/chordpro.js):
// chords above the lyrics, with Transpose (−/+, the new key shown), Capo,
// Chords on/off (lyrics only), text size and Print. Settings are only
// for this screen; the saved chart never changes.
import { parseChordPro, renderChordChart, creditsLine } from '../utils/chordpro.js';
import { t } from '../i18n.js';

function esc(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function mountChordChart(container, song) {
  const parsed = parseChordPro(song.chordpro || '');
  if (!parsed.key && song.key) parsed.key = song.key;
  const state = { transpose: 0, capo: 0, showChords: true, size: 16 };

  function draw() {
    const { html, soundKey, shapeKey } = renderChordChart(parsed, state);
    const credits = creditsLine({ ...parsed, authors: song.authors || parsed.authors, copyright: song.copyright || parsed.copyright, ccli: song.ccli_number || parsed.ccli });
    const btn = 'h-10 min-w-[40px] px-2.5 rounded-lg border border-slate-300 text-sm font-semibold text-slate-700 hover:bg-slate-50';
    container.innerHTML = `
      <div class="flex flex-wrap items-center gap-2 mb-3 text-sm">
        <span class="font-semibold text-slate-600">${t('chords.transpose')}</span>
        <button type="button" data-act="down" class="${btn}" aria-label="${esc(t('chords.down'))}">−</button>
        <span class="min-w-[52px] text-center font-bold text-indigo-700" data-el="key">${esc(soundKey || (state.transpose ? (state.transpose > 0 ? `+${state.transpose}` : state.transpose) : '—'))}</span>
        <button type="button" data-act="up" class="${btn}" aria-label="${esc(t('chords.up'))}">+</button>
        ${state.transpose ? `<button type="button" data-act="reset" class="h-10 px-2 text-sm text-indigo-700 hover:underline">${t('chords.original')}</button>` : ''}
        <label class="flex items-center gap-1.5 ml-2 text-slate-600 font-semibold">${t('chords.capo')}
          <select data-act="capo" class="h-10 border border-slate-300 rounded-lg px-2 font-normal">
            ${[0, 1, 2, 3, 4, 5, 6, 7].map((n) => `<option value="${n}" ${n === state.capo ? 'selected' : ''}>${n === 0 ? t('chords.noCapo') : n}</option>`).join('')}
          </select>
        </label>
        <label class="flex items-center gap-1.5 ml-2 text-slate-600 font-semibold"><input type="checkbox" data-act="chords" ${state.showChords ? 'checked' : ''} class="w-4 h-4"> ${t('chords.showChords')}</label>
        <span class="flex items-center gap-1 ml-2">
          <button type="button" data-act="smaller" class="${btn}" aria-label="${esc(t('chords.smaller'))}">A−</button>
          <button type="button" data-act="bigger" class="${btn}" aria-label="${esc(t('chords.bigger'))}">A+</button>
        </span>
        <button type="button" data-act="print" class="${btn} ml-auto">${t('chords.print')}</button>
      </div>
      ${state.capo && shapeKey ? `<p class="text-xs text-slate-500 mb-2">${esc(t('chords.capoNote', { capo: state.capo, shape: shapeKey, key: soundKey }))}</p>` : ''}
      <div data-el="chart" class="text-slate-800" style="font-size:${state.size}px">${html || `<p class="text-slate-500">${t('chords.empty')}</p>`}</div>
      ${credits ? `<p class="mt-4 pt-3 border-t border-slate-100 text-xs text-slate-500">${esc(credits)}</p>` : ''}
    `;
    const on = (act, ev, fn) => container.querySelector(`[data-act="${act}"]`)?.addEventListener(ev, fn);
    on('down', 'click', () => { state.transpose = ((state.transpose - 1 + 17) % 12) - 5; draw(); });
    on('up', 'click', () => { state.transpose = ((state.transpose + 1 + 17) % 12) - 5; draw(); });
    on('reset', 'click', () => { state.transpose = 0; draw(); });
    on('capo', 'change', (e) => { state.capo = Number(e.target.value) || 0; draw(); });
    on('chords', 'change', (e) => { state.showChords = e.target.checked; draw(); });
    on('smaller', 'click', () => { state.size = Math.max(12, state.size - 2); draw(); });
    on('bigger', 'click', () => { state.size = Math.min(30, state.size + 2); draw(); });
    on('print', 'click', () => printChart(song, parsed, state, credits, soundKey, shapeKey));
  }
  draw();
}

// A clean page with just the chart, in two columns, for printing or
// saving as PDF.
function printChart(song, parsed, state, credits, soundKey, shapeKey) {
  const { html } = renderChordChart(parsed, { ...state, chordColor: '#000000' });
  const w = window.open('', '_blank');
  if (!w) return;
  const meta = [soundKey && t('chords.keyIs', { key: soundKey }), state.capo ? t('chords.capoNote', { capo: state.capo, shape: shapeKey, key: soundKey }) : '', parsed.tempo && `${parsed.tempo} BPM`, parsed.time].filter(Boolean).join(' · ');
  w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${esc(song.title)}</title>
<style>
body{font-family:Inter,Arial,sans-serif;color:#000;margin:18mm 14mm;font-size:${Math.max(11, state.size - 3)}pt}
h1{font-size:20pt;margin:0 0 2pt} .meta{color:#444;font-size:10pt;margin-bottom:10pt}
.chart{column-count:2;column-gap:10mm} .chart>div{break-inside:avoid}
.flex{display:flex}.flex-wrap{flex-wrap:wrap}.items-end{align-items:flex-end}.inline-flex{display:inline-flex}.flex-col{flex-direction:column}
.whitespace-pre{white-space:pre}.whitespace-pre-wrap{white-space:pre-wrap}.font-bold{font-weight:700}.pr-1\\.5{padding-right:6px}.min-h-\\[1\\.3em\\]{min-height:1.3em}
.h-4{height:8pt}.mb-1{margin-bottom:2pt}.mt-2{margin-top:6pt}.text-xs{font-size:9pt}.uppercase{text-transform:uppercase}.tracking-wide{letter-spacing:.05em}.italic{font-style:italic}
.credits{margin-top:12pt;font-size:8pt;color:#444;border-top:1px solid #ccc;padding-top:4pt}
@page{size:auto;margin:12mm}
</style></head><body>
<h1>${esc(song.title)}</h1>${meta ? `<div class="meta">${esc(meta)}</div>` : ''}
<div class="chart">${html}</div>${credits ? `<div class="credits">${esc(credits)}</div>` : ''}
<script>window.onload=function(){window.print()}<\/script></body></html>`);
  w.document.close();
}
