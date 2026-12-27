// Media & Tech's live projection operator panel — picks a Bible verse,
// a song's lyrics, a background image, or a video (YouTube or a local
// file) and pushes it to whichever browser window has projector.html
// open. Sync happens over a BroadcastChannel, not the network — the
// operator and the projector only ever work as two windows on the
// SAME computer in real use (one laptop, HDMI out to the projector),
// so there's no reason this needs the internet at all. See
// js/utils/projection.js.
//
// Image/video/background are local files, picked straight from this
// computer, never uploaded anywhere — no Supabase Storage, no cost,
// and it works with no internet connection. The real trade-off: they
// only exist for the current session (nothing persists after a
// reload, and there's no cross-device "Library" to reuse from), and
// they can't be pre-picked into the Schedule days in advance the way
// a Bible verse or song can, since a local file only exists in this
// tab's memory at the moment you pick it, not as a stable link.
//
// Verse/song advance is deliberately "live on click", not stage-then-
// go — Next/Previous immediately re-broadcast, matching how an
// operator actually runs a service (there's no useful distinction
// between "preview" and "live" for a single-projector setup). A grid
// of jump-anywhere targets (Bible's Preview button, Song's slide grid,
// Image/Video's Preview button) stages into the Preview box first
// instead, since those are easier to mis-click — only the shared
// "Send to Live" arrow (or a double-click on a song slide) actually
// puts it on screen.
import { t } from '../i18n.js';
import { createProjectionChannel } from '../utils/projection.js';
import { extractYouTubeId } from '../utils/youtube.js';
import { splitLyricsIntoSlides } from '../utils/songSlides.js';
import { createSongCreatorModal } from './songCreatorModal.js';
import { createProjectionThemeModal } from './projectionThemeModal.js';
import * as localMediaStore from '../utils/localMediaStore.js';
import { isSupported as voiceSupported, buildBookAliases, createVoiceVerseDetector } from '../utils/voiceVerseDetector.js';
import { parseReference } from '../utils/bibleReferenceParser.js';
import { todayLocal } from '../utils/date.js';

// ---------- Calendar flyers ----------
// Flyers attached to Church Program events (Calendar / Upcoming events),
// offered in the Image panel so Media can put them on the projector.
// A flyer is usually square or portrait, so it is turned into a 16:9
// screen image first: the whole flyer centred on blurred edges, or
// filling the screen (edges cropped).
const CALENDAR_FLYER_BUCKET = 'church-program-flyers';
const SCREEN_W = 1920;
const SCREEN_H = 1080;

function loadCorsImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('image'));
    img.src = src;
  });
}

async function flyerToScreenImage(src, fit) {
  const img = await loadCorsImage(src);
  const iw = img.naturalWidth;
  const ih = img.naturalHeight;
  const out = document.createElement('canvas');
  out.width = SCREEN_W;
  out.height = SCREEN_H;
  const ctx = out.getContext('2d');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  const cover = Math.max(SCREEN_W / iw, SCREEN_H / ih);
  if (fit === 'fill') {
    ctx.drawImage(img, (SCREEN_W - iw * cover) / 2, (SCREEN_H - ih * cover) / 2, iw * cover, ih * cover);
  } else {
    // Blurred edges: shrink a filled copy a lot, stretch it back, darken.
    const tiny = document.createElement('canvas');
    tiny.width = 80;
    tiny.height = 45;
    const tc = Math.max(80 / iw, 45 / ih);
    tiny.getContext('2d').drawImage(img, (80 - iw * tc) / 2, (45 - ih * tc) / 2, iw * tc, ih * tc);
    ctx.drawImage(tiny, 0, 0, SCREEN_W, SCREEN_H);
    ctx.fillStyle = 'rgba(0,0,0,0.3)';
    ctx.fillRect(0, 0, SCREEN_W, SCREEN_H);
    const contain = Math.min(SCREEN_W / iw, SCREEN_H / ih);
    ctx.drawImage(img, (SCREEN_W - iw * contain) / 2, (SCREEN_H - ih * contain) / 2, iw * contain, ih * contain);
  }
  return new Promise((resolve) => out.toBlob(resolve, 'image/jpeg', 0.92));
}

// Lazy-loaded only when the Presentation panel's PDF import is
// actually used -- same version/CDN already proven elsewhere in this
// app (offeringsImport.js, preachingScheduleImport.js).
const PDFJS_VERSION = '4.0.379';
let pdfjsLibPromise = null;
function loadPdfJs() {
  if (!pdfjsLibPromise) {
    pdfjsLibPromise = import(`https://cdn.jsdelivr.net/npm/pdfjs-dist@${PDFJS_VERSION}/build/pdf.min.mjs`).then((lib) => {
      lib.GlobalWorkerOptions.workerSrc = `https://cdn.jsdelivr.net/npm/pdfjs-dist@${PDFJS_VERSION}/build/pdf.worker.min.mjs`;
      return lib;
    });
  }
  return pdfjsLibPromise;
}

// Each PDF page becomes one image-only slide -- a page is already a
// fixed, image-like layout, so this is solid with no fidelity caveats
// (unlike the PPTX import below).
async function extractPdfPagesAsSlides(file) {
  const pdfjsLib = await loadPdfJs();
  const buffer = await file.arrayBuffer();
  const pdf = await pdfjsLib.getDocument({ data: buffer }).promise;
  const slides = [];
  for (let pageNum = 1; pageNum <= pdf.numPages; pageNum += 1) {
    const page = await pdf.getPage(pageNum);
    const viewport = page.getViewport({ scale: 2 });
    const canvas = document.createElement('canvas');
    canvas.width = viewport.width;
    canvas.height = viewport.height;
    await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
    slides.push({ id: crypto.randomUUID(), text: '', backgroundColor: '#000000', backgroundBlob: blob });
  }
  return slides;
}

// Best-effort only -- there's no reliable client-side PPTX renderer
// that preserves real PowerPoint layouts/fonts/animations. A .pptx is
// a zip of XML; this reads each slide's plain text runs (<a:t>) and
// drops them onto a plain text-only slide, in slide order. Works for
// simple/text-heavy decks; does NOT reproduce images, positioning, or
// complex layouts -- the in-app help text next to the import button
// says this and recommends exporting to PDF from PowerPoint instead.
const JSZIP_VERSION = '3.10.1';
let jszipLibPromise = null;
function loadJSZip() {
  if (!jszipLibPromise) {
    jszipLibPromise = import(`https://cdn.jsdelivr.net/npm/jszip@${JSZIP_VERSION}/+esm`).then((m) => m.default);
  }
  return jszipLibPromise;
}

function decodeXmlEntities(str) {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

async function extractPptxSlideTexts(file) {
  const JSZip = await loadJSZip();
  const zip = await JSZip.loadAsync(file);
  const slideFiles = Object.keys(zip.files)
    .filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name))
    .sort((a, b) => Number(a.match(/slide(\d+)\.xml/)[1]) - Number(b.match(/slide(\d+)\.xml/)[1]));
  const texts = [];
  for (const name of slideFiles) {
    const xml = await zip.files[name].async('text');
    const runs = [...xml.matchAll(/<a:t>([^<]*)<\/a:t>/g)].map((m) => decodeXmlEntities(m[1]));
    texts.push(runs.join('\n'));
  }
  return texts;
}

// Persists the OPERATOR panel's own idea of "what's going on" across a
// reload/re-mount (this component is torn down and rebuilt from
// scratch on every department switch, let alone a real page refresh --
// see js/deptProjection.js). The actual projector window is a separate
// window/BroadcastChannel listener and is completely unaffected by any
// of this -- it just keeps showing whatever it last received. This is
// purely about the operator's own panel not silently forgetting which
// tab/verse/song/font-scale/schedule-item was active, which otherwise
// looks exactly like "everything reset" even though the audience saw
// no interruption at all.
//
// Only DB-restorable descriptors are stored (translation/book/chapter/
// verse ids, songId/slideIndex) -- never a Blob (can't be serialized),
// which is why a local image/video can't be restored the same way; see
// the `kind === 'image' | 'video'` branch below.
const PROJECTION_STATE_KEY = 'choir-hub-projection-state';

function saveProjectionState(state) {
  try { localStorage.setItem(PROJECTION_STATE_KEY, JSON.stringify(state)); } catch { /* storage full/disabled -- just won't restore next time */ }
}

function readProjectionState() {
  try { return JSON.parse(localStorage.getItem(PROJECTION_STATE_KEY) || 'null'); } catch { return null; }
}

export function renderProjectionControl(container, { supabase }) {
  container.innerHTML = `
    <div class="proj-console mb-6">
      <div class="proj-bar">
        <div class="flex items-center gap-3 min-w-0">
          <h2 class="font-display text-[20px] text-white m-0">${t('projection.title')}</h2>
          <span data-el="screen-status" class="proj-status" title="${t('projection.statusHint')}"><span class="proj-status-dot"></span><span data-el="screen-status-text">${t('projection.screenOff')}</span></span>
        </div>
        <div class="flex items-center gap-2 flex-wrap">
          <button type="button" data-action="open-screen" class="proj-btn proj-btn--gold">
            <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="4" width="20" height="13" rx="2"/><path d="M8 21h8M12 17v4"/></svg>
            ${t('projection.openScreen')}
          </button>
          <button type="button" data-action="enter-fullscreen" class="proj-btn hidden" title="${t('projection.fullscreenHint')}">⛶ ${t('projection.fullscreen')}</button>
          <button type="button" data-action="exit-fullscreen" class="proj-btn hidden">${t('projection.exitFullscreen')}</button>
          <button type="button" data-action="close-screen" class="proj-btn">${t('projection.closeScreen')}</button>
          <button type="button" data-action="blank" class="proj-btn" title="${t('projection.blankShortcut')}">
            <svg class="w-4 h-4" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/></svg>
            ${t('projection.blankScreen')} <kbd class="proj-kbd">B</kbd>
          </button>
          <button type="button" data-action="open-themes" class="proj-btn">${t('projection.themes')}</button>
          <button type="button" data-action="setup-local-folder" data-el="local-folder-btn" class="proj-btn">${t('projection.setupLocalFolder')}</button>
        </div>
      </div>
      <p data-el="sound-warning" class="hidden m-0 px-4 py-2.5 text-sm font-semibold" style="background:#7C2D12;color:#fff">🔇 <span data-el="sound-warning-text"></span></p>
      <div class="proj-grid">
      <div class="proj-sources">

      <div class="mb-4 pb-4 border-b border-[#EFEBE2]">
        <div class="flex flex-wrap items-center gap-4">
          <div class="flex items-center gap-2">
            <label class="text-sm text-slate-600">${t('projection.textSize')}</label>
            <input type="range" data-el="font-scale" min="50" max="600" step="10" value="100" class="w-32" />
            <span data-el="font-scale-value" class="text-sm text-slate-500 w-12">100%</span>
          </div>
          <div class="flex items-center gap-2">
            <label class="text-sm text-slate-600">${t('projection.background')}</label>
            <img data-el="backdrop-thumb" class="hidden w-10 h-10 object-cover rounded border border-slate-200" alt="" />
            <label class="px-2.5 py-1 rounded-lg bg-slate-100 text-slate-700 text-xs font-medium hover:bg-slate-200 cursor-pointer">
              ${t('projection.uploadBackground')}
              <input type="file" accept="image/*" data-el="backdrop-input" class="hidden" />
            </label>
            <button type="button" data-action="clear-backdrop" data-el="clear-backdrop-btn" class="hidden px-2.5 py-1 rounded-lg bg-slate-100 text-slate-700 text-xs font-medium hover:bg-slate-200">
              ${t('projection.clearBackground')}
            </button>
          </div>
        </div>
      </div>

      <div class="proj-tabs mb-4" role="tablist">
        <button type="button" role="tab" data-mode-tab="bible">${t('projection.bibleTab')}</button>
        <button type="button" role="tab" data-mode-tab="song">${t('projection.songTab')}</button>
        <button type="button" role="tab" data-mode-tab="media">${t('projection.mediaTab')}</button>
        <button type="button" role="tab" data-mode-tab="schedule">${t('projection.scheduleTab')}</button>
      </div>

      <div data-el="bible-panel">
        <div data-el="voice-controls" class="hidden items-center gap-2 mb-2 flex-wrap">
          <button type="button" data-el="voice-toggle-btn" class="px-2.5 py-1 rounded-lg bg-slate-100 text-slate-700 text-xs font-medium hover:bg-slate-200">
            🎤 ${t('projection.voiceListen')}
          </button>
          <select data-el="voice-lang-select" class="border border-slate-300 rounded-lg px-2 py-1 text-xs">
            <option value="fr-CA">${t('projection.voiceLangFrenchCa')}</option>
            <option value="fr-FR">${t('projection.voiceLangFrench')}</option>
            <option value="en-US">${t('projection.voiceLangEnglish')}</option>
          </select>
          <span data-el="voice-hint" class="text-xs text-slate-400">${t('projection.voiceHint')}</span>
        </div>
        <p data-el="voice-heard" class="hidden mb-2 px-3 py-1.5 rounded-lg bg-slate-50 border border-slate-200 text-xs text-slate-600 truncate"></p>
        <div data-el="voice-suggestion" class="hidden items-center justify-between gap-2 mb-2 px-3 py-2 rounded-lg bg-amber-50 border border-amber-200 text-sm">
          <span data-el="voice-suggestion-text" class="text-amber-800 font-medium"></span>
          <span class="flex gap-1.5 shrink-0">
            <button type="button" data-action="voice-show" class="px-2.5 py-1 rounded-lg bg-indigo-600 text-white text-xs font-medium hover:bg-indigo-700">${t('projection.voiceShow')}</button>
            <button type="button" data-action="voice-dismiss" class="px-2.5 py-1 rounded-lg bg-slate-100 text-slate-700 text-xs font-medium hover:bg-slate-200">${t('projection.voiceDismiss')}</button>
          </span>
        </div>
        <div class="relative mb-2">
          <input type="text" data-el="book-search" placeholder="${t('projection.bookSearchPlaceholder')}" autocomplete="off"
                 class="w-full border border-slate-300 rounded-lg px-2 py-1.5 text-sm" />
          <div data-el="book-suggestions" class="hidden absolute z-10 mt-1 w-full bg-white border border-slate-200 rounded-lg shadow-lg max-h-48 overflow-y-auto"></div>
          <p data-el="bible-search-status" class="hidden text-xs text-amber-600 mt-1"></p>
        </div>
        <div class="grid sm:grid-cols-4 gap-3 mb-3">
          <select data-el="translation-select" class="border border-slate-300 rounded-lg px-2 py-1.5 text-sm">
            <option value="lsg">${t('projection.translationLsg')}</option>
            <option value="web">${t('projection.translationWeb')}</option>
          </select>
          <select data-el="book-select" class="border border-slate-300 rounded-lg px-2 py-1.5 text-sm sm:col-span-2"></select>
          <select data-el="chapter-select" class="border border-slate-300 rounded-lg px-2 py-1.5 text-sm"></select>
        </div>
        <div class="flex flex-wrap items-center gap-2 mb-3">
          <select data-el="verse-select" class="border border-slate-300 rounded-lg px-2 py-1.5 text-sm flex-1 min-w-0 basis-full sm:basis-0"></select>
          <button type="button" data-action="project-verse" class="px-3 py-1.5 rounded-lg bg-indigo-600 text-white text-sm font-medium hover:bg-indigo-700 disabled:opacity-50">
            ${t('projection.preview')}
          </button>
          <button type="button" data-action="schedule-verse" class="px-3 py-1.5 rounded-lg bg-slate-100 text-slate-700 text-sm font-medium hover:bg-slate-200 disabled:opacity-50">
            ${t('projection.addToSchedule')}
          </button>
        </div>
        <div class="flex items-center gap-2">
          <button type="button" data-action="prev-verse" class="px-3 py-1.5 rounded-lg bg-slate-100 text-slate-700 text-sm font-medium hover:bg-slate-200 disabled:opacity-50">&larr; ${t('projection.previous')}</button>
          <button type="button" data-action="next-verse" class="px-3 py-1.5 rounded-lg bg-slate-100 text-slate-700 text-sm font-medium hover:bg-slate-200 disabled:opacity-50">${t('projection.next')} &rarr;</button>
        </div>
      </div>

      <div data-el="song-panel" class="hidden">
        <div class="flex items-center gap-2 mb-2">
          <input type="text" data-el="song-search" placeholder="${t('projection.searchSongPlaceholder')}" class="flex-1 border border-slate-300 rounded-lg px-3 py-2 text-sm" />
          <button type="button" data-action="new-song" class="px-3 py-2 rounded-lg bg-slate-100 text-slate-700 text-sm font-medium hover:bg-slate-200 whitespace-nowrap">
            ${t('projection.newSong')}
          </button>
        </div>
        <div data-el="song-list" class="border border-slate-200 rounded-lg divide-y divide-slate-100 max-h-44 overflow-y-auto mb-3"></div>
        <div class="flex items-center gap-2 mb-2">
          <p data-el="song-selected" class="text-sm text-slate-600 flex-1"></p>
          <button type="button" data-action="schedule-song" class="hidden px-3 py-1.5 rounded-lg bg-slate-100 text-slate-700 text-sm font-medium hover:bg-slate-200">
            ${t('projection.addToSchedule')}
          </button>
        </div>
        <div data-el="slide-grid" class="flex flex-wrap gap-1.5 mb-3"></div>
        <div class="flex items-center gap-2">
          <button type="button" data-action="prev-slide" class="px-3 py-1.5 rounded-lg bg-slate-100 text-slate-700 text-sm font-medium hover:bg-slate-200 disabled:opacity-50" disabled>&larr; ${t('projection.previous')}</button>
          <button type="button" data-action="next-slide" class="px-3 py-1.5 rounded-lg bg-slate-100 text-slate-700 text-sm font-medium hover:bg-slate-200 disabled:opacity-50" disabled>${t('projection.next')} &rarr;</button>
          <span data-el="slide-position" class="text-sm text-slate-500"></span>
        </div>
      </div>

      <div data-el="media-panel" class="hidden">
        <div class="flex gap-1.5 mb-3 flex-wrap">
          <button type="button" data-media-kind="image" class="px-3 py-1.5 rounded-lg text-sm font-medium">${t('projection.kindImage')}</button>
          <button type="button" data-media-kind="video" class="px-3 py-1.5 rounded-lg text-sm font-medium">${t('projection.kindVideo')}</button>
          <button type="button" data-media-kind="presentation" class="px-3 py-1.5 rounded-lg text-sm font-medium">${t('projection.kindPresentation')}</button>
          <button type="button" data-media-kind="countdown" class="px-3 py-1.5 rounded-lg text-sm font-medium">${t('projection.kindCountdown')}</button>
        </div>

        <div data-el="image-kind-panel" class="hidden">
          <div data-el="calendar-flyers" class="mb-4 rounded-xl border border-indigo-100 bg-indigo-50/50 p-3">
            <div class="flex items-center justify-between gap-2 mb-1 flex-wrap">
              <p class="text-sm font-semibold text-slate-700">📅 ${t('projection.calendarFlyers')}</p>
              <div class="flex gap-1 text-xs" data-el="calendar-flyer-fit">
                <button type="button" data-fit="whole" class="px-2 py-1 rounded-full border">${t('projection.flyerFitWhole')}</button>
                <button type="button" data-fit="fill" class="px-2 py-1 rounded-full border">${t('projection.flyerFitFill')}</button>
              </div>
            </div>
            <p class="text-xs text-slate-500 mb-2">${t('projection.calendarFlyersHint')}</p>
            <div data-el="calendar-flyer-list" class="flex gap-2 overflow-x-auto pb-1"><p class="text-xs text-slate-400">${t('common.loading')}</p></div>
          </div>
          <label class="inline-block px-3 py-1.5 rounded-lg bg-slate-100 text-slate-700 text-sm font-medium hover:bg-slate-200 cursor-pointer mb-3">
            ${t('projection.uploadImage')}
            <input type="file" accept="image/*" multiple data-el="image-input" class="hidden" />
          </label>
          <p class="text-xs text-slate-400 mb-3" data-el="image-local-hint">${t('projection.localFileHint')}</p>
          <div data-el="image-library" class="hidden mb-3"></div>
          <div class="mb-3">
            <img data-el="image-preview" class="hidden max-h-40 rounded-lg border border-slate-200" alt="" />
          </div>
          <button type="button" data-action="project-image" class="px-3 py-1.5 rounded-lg bg-indigo-600 text-white text-sm font-medium hover:bg-indigo-700 disabled:opacity-50" disabled>
            ${t('projection.preview')}
          </button>
        </div>

        <div data-el="video-kind-panel" class="hidden">
          <div class="flex items-center gap-2 mb-2">
            <input type="text" data-el="youtube-input" placeholder="${t('projection.youtubeUrlPlaceholder')}" class="flex-1 border border-slate-300 rounded-lg px-3 py-2 text-sm" />
            <button type="button" data-action="load-youtube" class="px-3 py-1.5 rounded-lg bg-slate-100 text-slate-700 text-sm font-medium hover:bg-slate-200">
              ${t('projection.load')}
            </button>
          </div>
          <label class="inline-block px-3 py-1.5 rounded-lg bg-slate-100 text-slate-700 text-sm font-medium hover:bg-slate-200 cursor-pointer mb-1">
            ${t('projection.uploadVideo')}
            <input type="file" accept="video/*" multiple data-el="video-input" class="hidden" />
          </label>
          <p class="text-xs text-slate-400 mb-3" data-el="video-local-hint">${t('projection.localFileHint')}</p>
          <div data-el="video-library" class="hidden mb-3"></div>
          <p data-el="video-selected" class="text-sm text-slate-600 mb-3"></p>
          <div data-el="video-bar" class="hidden mb-3 rounded-xl border border-slate-200 bg-slate-50 p-2.5">
            <div class="flex flex-wrap items-center gap-1.5">
              <button type="button" data-vc="prev" title="${t('projection.vPrev')}" class="h-10 min-w-[44px] px-2.5 rounded-lg bg-white border border-slate-300 text-sm font-semibold">⏮</button>
              <button type="button" data-vc="back" title="${t('projection.vBack')}" class="h-10 min-w-[44px] px-2.5 rounded-lg bg-white border border-slate-300 text-sm font-semibold">⏪ 10s</button>
              <button type="button" data-vc="play" class="h-10 px-4 rounded-lg bg-emerald-600 text-white text-sm font-bold">▶ ${t('projection.vPlay')}</button>
              <button type="button" data-vc="pause" class="h-10 px-4 rounded-lg bg-amber-500 text-white text-sm font-bold">⏸ ${t('projection.pause')}</button>
              <button type="button" data-vc="stop" class="h-10 px-4 rounded-lg bg-rose-600 text-white text-sm font-bold">⏹ ${t('projection.vStop')}</button>
              <button type="button" data-vc="fwd" title="${t('projection.vFwd')}" class="h-10 min-w-[44px] px-2.5 rounded-lg bg-white border border-slate-300 text-sm font-semibold">10s ⏩</button>
              <button type="button" data-vc="next" title="${t('projection.vNext')}" class="h-10 min-w-[44px] px-2.5 rounded-lg bg-white border border-slate-300 text-sm font-semibold">⏭</button>
              <span data-el="video-time" class="ml-auto text-xs font-mono text-slate-500"></span>
            </div>
            <p data-el="video-error" class="hidden mt-2 mb-0 text-sm font-semibold text-rose-700"></p>
          </div>
          <div class="flex items-center gap-2">
            <button type="button" data-action="project-video" class="px-3 py-1.5 rounded-lg bg-indigo-600 text-white text-sm font-medium hover:bg-indigo-700 disabled:opacity-50" disabled>
              ${t('projection.preview')}
            </button>
            <button type="button" data-action="toggle-video" class="hidden px-3 py-1.5 rounded-lg bg-slate-100 text-slate-700 text-sm font-medium hover:bg-slate-200 disabled:opacity-50" disabled>
              ${t('projection.pause')}
            </button>
          </div>
        </div>

        <div data-el="presentation-kind-panel" class="hidden">
          <div class="flex gap-1.5 mb-2 flex-wrap">
            <button type="button" data-action="add-slide" class="px-3 py-1.5 rounded-lg bg-slate-100 text-slate-700 text-sm font-medium hover:bg-slate-200">${t('projection.addSlide')}</button>
            <label class="px-3 py-1.5 rounded-lg bg-slate-100 text-slate-700 text-sm font-medium hover:bg-slate-200 cursor-pointer">
              ${t('projection.importPdf')}
              <input type="file" accept=".pdf" data-el="pdf-input" class="hidden" />
            </label>
            <label class="px-3 py-1.5 rounded-lg bg-slate-100 text-slate-700 text-sm font-medium hover:bg-slate-200 cursor-pointer">
              ${t('projection.importPptx')}
              <input type="file" accept=".pptx" data-el="pptx-input" class="hidden" />
            </label>
          </div>
          <p class="text-xs text-amber-600 mb-3">${t('projection.pptxCaveat')}</p>
          <div data-el="presentation-slide-grid" class="flex flex-wrap gap-1.5 mb-3"></div>
          <div data-el="presentation-editor" class="hidden border border-slate-200 rounded-lg p-3 mb-3">
            <label class="block text-xs font-medium text-slate-600 mb-1">${t('projection.slideText')}</label>
            <textarea data-el="slide-text-input" rows="2" class="w-full border border-slate-300 rounded-lg px-2 py-1.5 text-sm mb-2"></textarea>
            <div class="flex items-center gap-2 flex-wrap">
              <label class="text-xs text-slate-600">${t('projection.slideBackground')}</label>
              <input type="color" data-el="slide-color-input" value="#000000" class="w-10 h-8 border border-slate-300 rounded cursor-pointer" />
              <label class="px-2.5 py-1 rounded-lg bg-slate-100 text-slate-700 text-xs font-medium hover:bg-slate-200 cursor-pointer">
                ${t('projection.slideImage')}
                <input type="file" accept="image/*" data-el="slide-image-input" class="hidden" />
              </label>
              <button type="button" data-action="delete-slide" class="px-2.5 py-1 rounded-lg text-rose-600 hover:bg-rose-50 text-xs font-medium">${t('projection.deleteSlide')}</button>
            </div>
          </div>
          <div class="flex items-center gap-2">
            <button type="button" data-action="prev-presentation-slide" class="px-3 py-1.5 rounded-lg bg-slate-100 text-slate-700 text-sm font-medium hover:bg-slate-200 disabled:opacity-50" disabled>&larr; ${t('projection.previous')}</button>
            <button type="button" data-action="next-presentation-slide" class="px-3 py-1.5 rounded-lg bg-slate-100 text-slate-700 text-sm font-medium hover:bg-slate-200 disabled:opacity-50" disabled>${t('projection.next')} &rarr;</button>
          </div>
        </div>

        <div data-el="countdown-kind-panel" class="hidden">
          <div class="grid sm:grid-cols-2 gap-3 mb-3">
            <div>
              <label class="block text-xs font-medium text-slate-600 mb-1">${t('projection.countdownText')}</label>
              <input type="text" data-el="countdown-text-input" placeholder="${t('projection.countdownTextPlaceholder')}" class="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm" />
            </div>
            <div>
              <label class="block text-xs font-medium text-slate-600 mb-1">${t('projection.countdownMinutes')}</label>
              <input type="number" min="1" step="1" value="5" data-el="countdown-minutes-input" class="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm" />
            </div>
          </div>
          <button type="button" data-action="start-countdown" class="px-3 py-1.5 rounded-lg bg-indigo-600 text-white text-sm font-medium hover:bg-indigo-700">
            ${t('projection.startCountdown')}
          </button>
        </div>
      </div>

      <div data-el="schedule-panel" class="hidden">
        <div class="flex items-center gap-2 mb-3">
          <input type="date" data-el="schedule-date" class="border border-slate-300 rounded-lg px-2 py-1.5 text-sm" />
        </div>
        <p class="text-xs text-slate-400 mb-3">${t('projection.scheduleLocalHint')}</p>
        <div data-el="schedule-list" class="space-y-1.5"></div>
      </div>

      </div>
      <aside class="proj-monitors">
        <div>
          <div class="proj-mon-label">${t('projection.preview')} <span class="text-slate-400 normal-case font-normal tracking-normal">· ${t('projection.previewHint')}</span></div>
          <div data-el="preview-box" class="proj-monitor"><p class="proj-empty">${t('projection.nothingStaged')}</p></div>
        </div>
        <button type="button" data-action="send-staged" class="proj-send" disabled>
          ${t('projection.sendToLive')} <kbd class="proj-kbd">⏎</kbd>
        </button>
        <div>
          <div class="proj-mon-label proj-mon-label--live"><span class="proj-live-dot"></span>${t('projection.nowShowing')}</div>
          <div data-el="now-showing" class="proj-monitor proj-monitor--live"><p class="proj-empty">${t('projection.nothingLive')}</p></div>
        </div>
        <div class="grid grid-cols-2 gap-2">
          <button type="button" data-action="step-prev" class="proj-step">‹ ${t('projection.previous')} <kbd class="proj-kbd">←</kbd></button>
          <button type="button" data-action="step-next" class="proj-step">${t('projection.next')} › <kbd class="proj-kbd">→</kbd></button>
        </div>
        <p class="text-[11px] leading-snug text-slate-500">${t('projection.shortcutsHint')}</p>
      </aside>
      </div>
    </div>
  `;

  const translationSelectEl = container.querySelector('[data-el="translation-select"]');
  const voiceControlsEl = container.querySelector('[data-el="voice-controls"]');
  const voiceToggleBtn = container.querySelector('[data-el="voice-toggle-btn"]');
  const voiceLangSelectEl = container.querySelector('[data-el="voice-lang-select"]');
  const voiceSuggestionEl = container.querySelector('[data-el="voice-suggestion"]');
  const voiceSuggestionTextEl = container.querySelector('[data-el="voice-suggestion-text"]');
  const voiceShowBtn = container.querySelector('[data-action="voice-show"]');
  const voiceDismissBtn = container.querySelector('[data-action="voice-dismiss"]');
  const bookSearchEl = container.querySelector('[data-el="book-search"]');
  const bookSuggestionsEl = container.querySelector('[data-el="book-suggestions"]');
  const bibleSearchStatusEl = container.querySelector('[data-el="bible-search-status"]');
  const bookSelectEl = container.querySelector('[data-el="book-select"]');
  const chapterSelectEl = container.querySelector('[data-el="chapter-select"]');
  const verseSelectEl = container.querySelector('[data-el="verse-select"]');
  const prevVerseBtn = container.querySelector('[data-action="prev-verse"]');
  const nextVerseBtn = container.querySelector('[data-action="next-verse"]');
  const projectVerseBtn = container.querySelector('[data-action="project-verse"]');
  const scheduleVerseBtn = container.querySelector('[data-action="schedule-verse"]');

  const songSearchEl = container.querySelector('[data-el="song-search"]');
  const songListEl = container.querySelector('[data-el="song-list"]');
  const songSelectedEl = container.querySelector('[data-el="song-selected"]');
  const scheduleSongBtn = container.querySelector('[data-action="schedule-song"]');
  const slideGridEl = container.querySelector('[data-el="slide-grid"]');
  const prevSlideBtn = container.querySelector('[data-action="prev-slide"]');
  const nextSlideBtn = container.querySelector('[data-action="next-slide"]');
  const slidePositionEl = container.querySelector('[data-el="slide-position"]');

  const imageInputEl = container.querySelector('[data-el="image-input"]');
  const imagePreviewEl = container.querySelector('[data-el="image-preview"]');
  const projectImageBtn = container.querySelector('[data-action="project-image"]');
  const imageLibraryEl = container.querySelector('[data-el="image-library"]');
  const imageLocalHintEl = container.querySelector('[data-el="image-local-hint"]');

  const youtubeInputEl = container.querySelector('[data-el="youtube-input"]');
  const videoInputEl = container.querySelector('[data-el="video-input"]');
  const videoSelectedEl = container.querySelector('[data-el="video-selected"]');
  const projectVideoBtn = container.querySelector('[data-action="project-video"]');
  const toggleVideoBtn = container.querySelector('[data-action="toggle-video"]');
  const videoLibraryEl = container.querySelector('[data-el="video-library"]');
  const videoLocalHintEl = container.querySelector('[data-el="video-local-hint"]');

  const mediaKindBtns = container.querySelectorAll('[data-media-kind]');
  const mediaKindPanels = {
    image: container.querySelector('[data-el="image-kind-panel"]'),
    video: container.querySelector('[data-el="video-kind-panel"]'),
    presentation: container.querySelector('[data-el="presentation-kind-panel"]'),
    countdown: container.querySelector('[data-el="countdown-kind-panel"]'),
  };
  const presentationSlideGridEl = container.querySelector('[data-el="presentation-slide-grid"]');
  const presentationEditorEl = container.querySelector('[data-el="presentation-editor"]');
  const slideTextInputEl = container.querySelector('[data-el="slide-text-input"]');
  const slideColorInputEl = container.querySelector('[data-el="slide-color-input"]');
  const slideImageInputEl = container.querySelector('[data-el="slide-image-input"]');
  const pdfInputEl = container.querySelector('[data-el="pdf-input"]');
  const pptxInputEl = container.querySelector('[data-el="pptx-input"]');
  const prevPresentationSlideBtn = container.querySelector('[data-action="prev-presentation-slide"]');
  const nextPresentationSlideBtn = container.querySelector('[data-action="next-presentation-slide"]');
  const countdownTextInputEl = container.querySelector('[data-el="countdown-text-input"]');
  const countdownMinutesInputEl = container.querySelector('[data-el="countdown-minutes-input"]');

  const scheduleDateEl = container.querySelector('[data-el="schedule-date"]');
  const scheduleListEl = container.querySelector('[data-el="schedule-list"]');

  const localFolderBtnEl = container.querySelector('[data-el="local-folder-btn"]');

  const fontScaleEl = container.querySelector('[data-el="font-scale"]');
  const fontScaleValueEl = container.querySelector('[data-el="font-scale-value"]');
  const backdropThumbEl = container.querySelector('[data-el="backdrop-thumb"]');
  const backdropInputEl = container.querySelector('[data-el="backdrop-input"]');
  const clearBackdropBtn = container.querySelector('[data-el="clear-backdrop-btn"]');

  const nowShowingEl = container.querySelector('[data-el="now-showing"]');
  const previewBoxEl = container.querySelector('[data-el="preview-box"]');
  const sendStagedBtn = container.querySelector('[data-action="send-staged"]');
  const modeTabs = container.querySelectorAll('[data-mode-tab]');
  const panels = {
    bible: container.querySelector('[data-el="bible-panel"]'),
    song: container.querySelector('[data-el="song-panel"]'),
    media: container.querySelector('[data-el="media-panel"]'),
    schedule: container.querySelector('[data-el="schedule-panel"]'),
  };

  let books = [];
  let bookVerses = []; // [{chapter, verse, text}] for the selected book+translation, ordered
  let verseIndex = -1;

  let voiceAliases = []; // buildBookAliases(books) output, rebuilt once books loads
  let voiceDetector = null;
  let voiceSuggestion = null; // { bookNumber, chapter, verse } awaiting the operator's tap

  let allSongs = []; // [{id, title, lyrics}]
  let songsFromLocalCopy = false; // list read from the local folder copy (no internet)
  let songSlides = []; // [[line, line, ...], ...]
  let songTitle = '';
  let selectedSongId = null;
  let currentSongLyrics = ''; // raw text, only so it can be cached locally once shown — see cacheCurrentSongIfPossible()
  let slideIndex = -1; // which slide is actually LIVE

  // Shared across all four tabs — only one thing can be "next in line"
  // at a time, matching the single shared Preview box/arrow.
  let stagedKind = null; // 'bible' | 'song' | 'image' | 'video' | 'presentation' | null
  let stagedPayload = null; // exactly what gets sent, plus whatever contentPreviewHtml needs to render it
  let stagedBibleIndex = -1; // into bookVerses, when stagedKind === 'bible'
  let stagedSlideIndex = -1; // into songSlides, when stagedKind === 'song'
  let stagedPresentationSlideIndex = -1; // into presentationSlides, when stagedKind === 'presentation'

  let pendingImageBlob = null;
  let pendingImageObjectUrl = null; // this tab's own preview only — never sent over the channel

  let pendingVideo = null; // { source: 'youtube', videoId } or { source: 'file' } (the file itself is pendingVideoBlob)
  let pendingVideoBlob = null;
  let videoLoaded = false;
  let videoPlaying = false;

  let mediaKind = 'image'; // which of Image/Video/Presentation/Countdown is showing within the Media tab

  // Presentation: a hand-built or PDF/PPTX-imported slide deck, same
  // click-to-stage/double-click-to-go-live pattern as Songs. Each
  // slide: { text, backgroundColor, backgroundBlob }. Local-only, like
  // Image/Video — never persisted, nothing to restore after a reload.
  let presentationSlides = [];
  let presentationSlideIndex = -1; // which slide is actually LIVE
  let presentationEditIndex = -1; // which slide the editor box below the grid is currently editing

  let currentFontScale = 1;
  let currentBackdropBlob = null;
  let currentBackdropObjectUrl = null; // this tab's own toolbar thumbnail only

  let currentPayload = null;
  let projectorWindowRef = null;
  let liveScheduleItemId = null; // which schedule item (if any) is currently live — for the LIVE/NEXT badges

  let currentMode = 'bible';
  // What's actually live, as a restorable descriptor (ids, not the
  // rendered text) -- kept in sync alongside currentPayload at every
  // real send() call site, and written to localStorage so a reload
  // can rebuild the operator's own view of reality. See
  // saveProjectionState()/readProjectionState() above.
  let lastLiveDescriptor = null;

  function saveState() {
    saveProjectionState({ mode: currentMode, fontScale: currentFontScale, live: lastLiveDescriptor, liveScheduleItemId });
  }

  // Updates the operator's own "Now Showing" box from a restored
  // descriptor WITHOUT broadcasting anything -- the projector window
  // already has whatever it had before this panel reloaded; this is
  // only about this panel catching back up to that reality.
  function restoreNowShowing(payload) {
    currentPayload = payload;
    renderNowShowing(payload);
  }

  // --- Local folder storage (File System Access API) ---
  // Chromium-only -- the button itself is hidden entirely on
  // Firefox/Safari rather than shown-but-broken, and every other call
  // site below checks `localFolderHandle` before using it, falling
  // back to exactly today's in-memory-only behavior when it's null.
  let localFolderHandle = null;
  // True when a folder WAS set up before but the browser needs a
  // fresh click to re-confirm access (typically after the browser
  // itself restarted, not just a page reload) -- shown as "Reconnect"
  // rather than "Set Up" so it's obvious this isn't starting over.
  // Without this, a silently-refused permission check looked exactly
  // like "never configured", and Image/Video/Presentation fell back
  // to session-only (gone on the next reload) even though a real
  // folder was already on file.
  let needsFolderReconnect = false;

  if (!localMediaStore.isSupported()) {
    localFolderBtnEl.classList.add('hidden');
  } else {
    localMediaStore.getFolderHandle().then(async (handle) => {
      if (handle) {
        localFolderHandle = handle;
      } else {
        needsFolderReconnect = await localMediaStore.hasStoredFolderHandle();
      }
      onLocalFolderChanged();
    });
    localFolderBtnEl.addEventListener('click', async () => {
      const handle = needsFolderReconnect
        ? await localMediaStore.reconnectFolderAccess()
        : await localMediaStore.requestFolderAccess();
      if (handle) { localFolderHandle = handle; needsFolderReconnect = false; }
      onLocalFolderChanged();
    });
  }

  function onLocalFolderChanged() {
    localFolderBtnEl.textContent = localFolderHandle
      ? t('projection.localFolderConnected')
      : needsFolderReconnect ? t('projection.reconnectLocalFolder') : t('projection.setupLocalFolder');
    localFolderBtnEl.className = `proj-btn${localFolderHandle ? ' proj-btn--ok' : needsFolderReconnect ? ' proj-btn--warn' : ''}`;
    imageLocalHintEl.textContent = localFolderHandle ? t('projection.localFolderHint') : t('projection.localFileHint');
    videoLocalHintEl.textContent = localFolderHandle ? t('projection.localFolderHint') : t('projection.localFileHint');
    renderImageLibrary();
    renderVideoLibrary();
    restorePresentationState();
    if (localFolderHandle) loadSongList(); // copies the song library into the folder
  }

  // Always a multi-item library, with or without a local folder set
  // up -- folder-backed items persist across a reload (read from disk
  // via listFiles()); without a folder, items just live in these two
  // plain arrays for the rest of this session (same "local file,
  // nothing persists without a folder" tradeoff the local-file-hint
  // text already explains). Either way, every item picked stays
  // available for reselection and can be individually deleted --
  // adding a new one never silently discards the previous ones.
  let memoryImageItems = []; // [{name, blob}]
  let memoryVideoItems = []; // [{name, blob}]

  // Generic renderer for either library -- `items` is whatever the
  // caller already resolved (folder listing or the in-memory array),
  // `resolveBlob` loads each one's actual content (read from disk, or
  // just the already-in-memory blob) so a real thumbnail can be shown
  // instead of a plain filename -- picking the right one out of a
  // library of several images/videos by name alone meant opening each
  // in turn to check. `onPick` receives the already-loaded blob
  // (no second read); `onDelete` does the source-specific removal
  // (deleteFile() vs. an array splice). `thumbnailUrls` is the
  // caller's own array of object URLs from the PREVIOUS render, so
  // they can be revoked before new ones are minted.
  // projection-presentation.json and its per-slide background images
  // (presentation-*) live in the same folder as the Image/Video
  // library, but aren't meant to be pickable AS an image/video
  // themselves -- see savePresentationDeck()/restorePresentationDeck()
  // below.
  function isPresentationFile(name) {
    return name === 'projection-presentation.json' || name.startsWith('presentation-');
  }

  async function renderMediaLibrary(listEl, items, resolveBlob, onPick, onDelete, thumbnailUrls) {
    thumbnailUrls.splice(0).forEach((url) => URL.revokeObjectURL(url));
    if (items.length === 0) {
      listEl.classList.add('hidden');
      listEl.innerHTML = '';
      return;
    }
    listEl.classList.remove('hidden');
    listEl.innerHTML = `<p class="text-xs font-semibold text-slate-500 uppercase tracking-wide mb-1">${t('projection.library')}</p>
      <div class="flex flex-wrap gap-2" data-el="library-grid"></div>`;
    const gridEl = listEl.querySelector('[data-el="library-grid"]');

    const blobs = await Promise.all(items.map((item) => resolveBlob(item)));
    gridEl.innerHTML = items.map((item, idx) => {
      const url = URL.createObjectURL(blobs[idx]);
      thumbnailUrls.push(url);
      const isVideo = (blobs[idx].type || '').startsWith('video/');
      const thumb = isVideo
        ? `<video src="${escapeAttr(url)}" class="w-16 h-16 object-cover rounded-lg bg-black" muted playsinline preload="auto"></video>`
        : `<img src="${escapeAttr(url)}" class="w-16 h-16 object-cover rounded-lg border border-slate-200" alt="" />`;
      return `
        <div class="relative">
          <button type="button" data-library-pick="${idx}" title="${escapeAttr(item.name)}" class="block">${thumb}</button>
          <button type="button" data-library-delete="${idx}" title="${t('projection.deleteMedia')}"
                  class="absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full bg-slate-700 text-white text-xs leading-none hover:bg-rose-600">&times;</button>
        </div>
      `;
    }).join('');

    gridEl.querySelectorAll('[data-library-pick]').forEach((btn) => {
      const idx = Number(btn.dataset.libraryPick);
      btn.addEventListener('click', () => onPick(blobs[idx], items[idx]));
    });
    gridEl.querySelectorAll('[data-library-delete]').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        await onDelete(items[Number(btn.dataset.libraryDelete)]);
      });
    });
  }

  function selectImageFile(file) {
    if (pendingImageObjectUrl) URL.revokeObjectURL(pendingImageObjectUrl);
    pendingImageBlob = file;
    pendingImageObjectUrl = URL.createObjectURL(file);
    imagePreviewEl.src = pendingImageObjectUrl;
    imagePreviewEl.classList.remove('hidden');
    projectImageBtn.disabled = false;
  }

  // ---- Calendar flyers (Church Program events with a flyer) ----
  const calendarFlyerListEl = container.querySelector('[data-el="calendar-flyer-list"]');
  const calendarFlyerFitEl = container.querySelector('[data-el="calendar-flyer-fit"]');
  let calendarFlyerFit = 'whole';
  let calendarFlyers = [];
  function paintFlyerFit() {
    calendarFlyerFitEl.querySelectorAll('[data-fit]').forEach((b) => {
      const on = b.dataset.fit === calendarFlyerFit;
      b.className = `px-2 py-1 rounded-full border ${on ? 'bg-indigo-600 border-indigo-600 text-white' : 'bg-white border-slate-300 text-slate-600'}`;
    });
  }
  calendarFlyerFitEl.querySelectorAll('[data-fit]').forEach((b) => b.addEventListener('click', () => {
    calendarFlyerFit = b.dataset.fit;
    paintFlyerFit();
  }));
  paintFlyerFit();

  async function loadCalendarFlyers() {
    try {
      const { data: rows, error } = await supabase
        .from('church_program_dates')
        .select('date, program:church_programs!program_id ( id, title, flyer_storage_path )')
        .gte('date', todayLocal())
        .order('date', { ascending: true })
        .limit(60);
      if (error) throw error;
      const seen = new Map();
      (rows || []).forEach((r) => {
        if (!r.program?.flyer_storage_path || seen.has(r.program.id)) return;
        seen.set(r.program.id, { id: r.program.id, title: r.program.title, date: r.date, path: r.program.flyer_storage_path });
      });
      let fromCalendar = [...seen.values()];
      if (fromCalendar.length) {
        const { data: signed } = await supabase.storage.from(CALENDAR_FLYER_BUCKET)
          .createSignedUrls(fromCalendar.map((f) => f.path), 6 * 3600);
        fromCalendar.forEach((f, i) => { f.url = signed?.[i]?.signedUrl || null; f.kind = 'calendar'; });
        fromCalendar = fromCalendar.filter((f) => f.url);
      }
      // Flyers Media admins chose for a service (Flyers → Service flyers),
      // today and the next two weeks, shown first.
      const until = new Date();
      until.setDate(until.getDate() + 14);
      const untilIso = `${until.getFullYear()}-${String(until.getMonth() + 1).padStart(2, '0')}-${String(until.getDate()).padStart(2, '0')}`;
      const { data: svc } = await supabase.from('service_flyers')
        .select('id, service_date, title, image_path, media_type')
        .gte('service_date', todayLocal()).lte('service_date', untilIso)
        .order('service_date').order('sort_order').order('created_at');
      const fromService = (svc || []).map((r) => ({
        id: r.id, kind: 'service', title: r.title, date: r.service_date, video: r.media_type === 'video',
        url: supabase.storage.from('flyers').getPublicUrl(r.image_path).data.publicUrl,
      }));
      calendarFlyers = [...fromService, ...fromCalendar];
      if (!calendarFlyers.length) {
        calendarFlyerListEl.innerHTML = `<p class="text-xs text-slate-400">${t('projection.calendarFlyersNone')}</p>`;
        return;
      }
      const today = todayLocal();
      calendarFlyerListEl.innerHTML = calendarFlyers.map((f, i) => `
        <button type="button" data-calendar-flyer="${i}" title="${escapeAttr(f.title)}" class="shrink-0 w-28 text-left rounded-lg bg-white border ${f.kind === 'service' ? 'border-emerald-300' : 'border-slate-200'} hover:border-indigo-400 overflow-hidden">
          ${f.video
            ? `<span class="relative block w-28 h-20 bg-black"><video src="${escapeAttr(f.url)}#t=0.5" muted playsinline preload="metadata" class="w-28 h-20 object-cover"></video><span class="absolute inset-0 flex items-center justify-center text-white text-2xl">▶</span></span>`
            : `<img src="${escapeAttr(f.url)}" alt="" class="w-28 h-20 object-cover bg-slate-100" />`}
          <span class="block px-1.5 pt-1 text-[11px] font-medium text-slate-700 truncate">${f.video ? '🎬 ' : ''}${escapeHtml(f.title)}</span>
          <span class="block px-1.5 pb-1 text-[10px] ${f.kind === 'service' ? 'text-emerald-700' : 'text-slate-400'}">${f.kind === 'service' ? '📺' : '📅'} ${escapeHtml(f.date === today ? t('projection.flyerToday') : f.date)}</span>
        </button>`).join('');
      calendarFlyerListEl.querySelectorAll('[data-calendar-flyer]').forEach((btn) => btn.addEventListener('click', async () => {
        const f = calendarFlyers[Number(btn.dataset.calendarFlyer)];
        btn.classList.add('opacity-50');
        try {
          // A service video (sql 207): load it into the video bar.
          if (f.video) {
            const res = await fetch(f.url);
            if (!res.ok) throw new Error('video');
            const blob = await res.blob();
            container.querySelector('[data-media-kind="video"]')?.click();
            selectVideoFile(new File([blob], `${f.title}.${(f.url.split('.').pop() || 'mp4').split('?')[0]}`, { type: blob.type || 'video/mp4' }), null);
            container.querySelector('[data-el="video-bar"]')?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
            return;
          }
          const blob = await flyerToScreenImage(f.url, calendarFlyerFit);
          if (!blob) throw new Error('image');
          selectImageFile(blob);
          imagePreviewEl.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
        } catch {
          calendarFlyerListEl.insertAdjacentHTML('beforeend', `<p class="text-xs text-rose-600">${t('projection.calendarFlyerFailed')}</p>`);
        } finally {
          btn.classList.remove('opacity-50');
        }
      }));
    } catch {
      calendarFlyerListEl.innerHTML = `<p class="text-xs text-rose-600">${t('projection.calendarFlyerFailed')}</p>`;
    }
  }
  loadCalendarFlyers();

  let imageThumbnailUrls = [];
  async function renderImageLibrary() {
    if (localFolderHandle) {
      const files = await localMediaStore.listFiles(localFolderHandle);
      const items = files.filter((f) => f.name !== 'projection-songs-cache.json' && !isPresentationFile(f.name));
      await renderMediaLibrary(imageLibraryEl, items, (item) => localMediaStore.readFile(localFolderHandle, item.name), (blob) => selectImageFile(blob), async (item) => {
        await localMediaStore.deleteFile(localFolderHandle, item.name);
        renderImageLibrary();
      }, imageThumbnailUrls);
    } else {
      await renderMediaLibrary(imageLibraryEl, memoryImageItems, (item) => item.blob, (blob) => selectImageFile(blob), (item) => {
        memoryImageItems = memoryImageItems.filter((i) => i !== item);
        renderImageLibrary();
      }, imageThumbnailUrls);
    }
  }

  function selectVideoFile(file, item) {
    pendingVideo = { source: 'file' };
    pendingVideoBlob = file;
    videoSelectedEl.textContent = `${t('projection.videoReady')} (${file.name || item?.name || ''})`;
    projectVideoBtn.disabled = false;
    if (item) videoListIndex = videoListItems.indexOf(item);
    showVideoBar();
  }

  // --- Video bar: Previous / -10 s / Play / Pause / Stop / +10 s / Next ---
  const videoBarEl = container.querySelector('[data-el="video-bar"]');
  const videoTimeEl = container.querySelector('[data-el="video-time"]');
  const videoErrorEl = container.querySelector('[data-el="video-error"]');
  let videoListItems = [];
  let videoListResolve = null;
  let videoListIndex = -1;
  let liveVideoBlob = null; // what the projector is playing (to know if Play must send a new one)
  const isVideoName = (name) => /\.(mp4|m4v|mov|webm|ogv|ogg|mkv|avi|3gp)$/i.test(name || '');
  function showVideoBar() {
    videoBarEl.classList.remove('hidden');
    videoErrorEl.classList.add('hidden');
    container.querySelector('[data-vc="prev"]').disabled = videoListIndex <= 0;
    container.querySelector('[data-vc="next"]').disabled = videoListIndex < 0 || videoListIndex >= videoListItems.length - 1;
  }
  const fmtTime = (s) => { s = Math.max(0, Math.floor(s || 0)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
  function videoPlay() {
    if (!pendingVideo) return;
    const same = videoLoaded && (pendingVideo.source === 'youtube'
      ? currentPayload?.kind === 'video' && currentPayload.videoId === pendingVideo.videoId
      : liveVideoBlob === pendingVideoBlob);
    if (same) {
      videoPlaying = true;
      send({ kind: 'video', action: 'resume', source: pendingVideo.source, videoId: pendingVideo.videoId });
      return;
    }
    // Straight to the projector (no Preview / arrow step needed).
    videoLoaded = true;
    videoPlaying = true;
    liveVideoBlob = pendingVideo.source === 'file' ? pendingVideoBlob : null;
    videoErrorEl.classList.add('hidden');
    lastLiveDescriptor = { kind: 'video' };
    toggleVideoBtn.disabled = false;
    send(buildVideoPlayPayload());
  }
  async function videoStep(dir) {
    const idx = videoListIndex + dir;
    if (!videoListResolve || idx < 0 || idx >= videoListItems.length) return;
    const item = videoListItems[idx];
    const blob = await videoListResolve(item);
    const wasPlaying = videoLoaded && videoPlaying;
    selectVideoFile(blob, item);
    if (wasPlaying) videoPlay();
  }
  container.querySelector('[data-vc="play"]').addEventListener('click', videoPlay);
  container.querySelector('[data-vc="pause"]').addEventListener('click', () => {
    if (!videoLoaded) return;
    videoPlaying = false;
    send({ kind: 'video', action: 'pause', source: pendingVideo.source, videoId: pendingVideo.videoId });
  });
  container.querySelector('[data-vc="stop"]').addEventListener('click', () => {
    videoLoaded = false;
    videoPlaying = false;
    liveVideoBlob = null;
    videoTimeEl.textContent = '';
    lastLiveDescriptor = { kind: 'blank' };
    send({ kind: 'blank' });
  });
  // Seeking is an instruction only: not kept as "what is showing".
  const seek = (delta) => { if (videoLoaded) channel.postMessage({ event: 'show', payload: { kind: 'video', action: 'seek', delta, source: pendingVideo?.source } }); };
  container.querySelector('[data-vc="back"]').addEventListener('click', () => seek(-10));
  container.querySelector('[data-vc="fwd"]').addEventListener('click', () => seek(10));
  container.querySelector('[data-vc="prev"]').addEventListener('click', () => videoStep(-1));
  container.querySelector('[data-vc="next"]').addEventListener('click', () => videoStep(1));

  let videoThumbnailUrls = [];
  async function renderVideoLibrary() {
    if (localFolderHandle) {
      const files = await localMediaStore.listFiles(localFolderHandle);
      const items = files.filter((f) => f.name !== 'projection-songs-cache.json' && !isPresentationFile(f.name) && isVideoName(f.name));
      videoListItems = items;
      videoListResolve = (item) => localMediaStore.readFile(localFolderHandle, item.name);
      await renderMediaLibrary(videoLibraryEl, items, (item) => localMediaStore.readFile(localFolderHandle, item.name), (blob, item) => selectVideoFile(blob, item), async (item) => {
        await localMediaStore.deleteFile(localFolderHandle, item.name);
        renderVideoLibrary();
      }, videoThumbnailUrls);
    } else {
      videoListItems = memoryVideoItems;
      videoListResolve = (item) => item.blob;
      await renderMediaLibrary(videoLibraryEl, memoryVideoItems, (item) => item.blob, (blob, item) => selectVideoFile(blob, item), (item) => {
        memoryVideoItems = memoryVideoItems.filter((i) => i !== item);
        renderVideoLibrary();
      }, videoThumbnailUrls);
    }
  }

  // BroadcastChannel, not Supabase Realtime — see js/utils/projection.js.
  // Works only between windows on this same computer/browser, which is
  // exactly the real setup (laptop -> HDMI -> projector), and means
  // none of this needs an internet connection once the page has loaded.
  const channel = createProjectionChannel();
  // Projector connection: projector.html says 'hello' on open, 'ping'
  // every few seconds and 'bye' when closed.
  const screenStatusEl = container.querySelector('[data-el="screen-status"]');
  const screenStatusTextEl = container.querySelector('[data-el="screen-status-text"]');
  let lastScreenPing = 0;
  let screenFullscreen = false;
  // The projector window tells us when it still needs one click for sound.
  const soundWarningEl = container.querySelector('[data-el="sound-warning"]');
  const soundWarningTextEl = container.querySelector('[data-el="sound-warning-text"]');
  function updateSoundWarning(needsClick, blocked) {
    const show = !!(blocked || needsClick);
    soundWarningEl.classList.toggle('hidden', !show);
    soundWarningTextEl.textContent = blocked ? t('projection.soundBlocked') : t('projection.soundNeedsClick');
  }
  const enterFsBtn = container.querySelector('[data-action="enter-fullscreen"]');
  const exitFsBtn = container.querySelector('[data-action="exit-fullscreen"]');
  function updateScreenStatus() {
    const on = Date.now() - lastScreenPing < 8000 || !!(projectorWindowRef && !projectorWindowRef.closed);
    screenStatusEl.classList.toggle('is-on', on);
    screenStatusTextEl.textContent = on ? t('projection.screenOn') : t('projection.screenOff');
    // "Full screen" (gold) while the projector is open but not yet full
    // screen; "Exit full screen" once it is.
    const canDelegate = !!(projectorWindowRef && !projectorWindowRef.closed);
    enterFsBtn.classList.toggle('hidden', !(on && !screenFullscreen && canDelegate));
    enterFsBtn.classList.toggle('proj-btn--gold', on && !screenFullscreen);
    exitFsBtn.classList.toggle('hidden', !(on && screenFullscreen));
  }
  const screenStatusTimer = setInterval(updateScreenStatus, 2000);
  channel.onmessage = (e) => {
    if (e.data?.event === 'video-time') {
      videoTimeEl.textContent = e.data.d ? `${fmtTime(e.data.t)} / ${fmtTime(e.data.d)}${e.data.paused ? ' ⏸' : ''}` : '';
      return;
    }
    if (e.data?.event === 'video-error') {
      videoErrorEl.textContent = t('projection.vFormatError');
      videoErrorEl.classList.remove('hidden');
      return;
    }
    if (e.data?.event === 'ping') {
      lastScreenPing = Date.now();
      if (typeof e.data.fullscreen === 'boolean') screenFullscreen = e.data.fullscreen;
      if ('needsClick' in e.data) updateSoundWarning(e.data.needsClick, e.data.soundBlocked);
      updateScreenStatus();
      return;
    }
    if (e.data?.event === 'bye') { updateSoundWarning(false, false); lastScreenPing = 0; setTimeout(updateScreenStatus, 300); return; }
    if (e.data?.event !== 'hello') return;
    lastScreenPing = Date.now();
    updateScreenStatus();
    // The projector just (re)connected — resend what's live, the
    // current backdrop, and every category's active theme, since it
    // has no other way to know any of them.
    channel.postMessage({ event: 'show', payload: currentPayload || { kind: 'blank' } });
    channel.postMessage({ event: 'backdrop', blob: currentBackdropBlob });
    Object.entries(activeThemes).forEach(([category, theme]) => {
      if (theme) channel.postMessage({ event: 'theme', category, theme });
    });
  };

  // Always asks which screen first -- on the very first open AND every
  // time after, including while a projector window is already live,
  // so a wrong pick can be corrected without a separate control. The
  // picker modal itself opens synchronously (a loading state, filled
  // in once screen detection resolves) so that it's always the
  // PICKER'S OWN button click -- not this outer click, and not the
  // async detection in between -- that fires window.open(). That
  // keeps that call's activation fresh regardless of how long
  // detection takes, which is what lets the new window's own on-load
  // requestFullscreen() (projectorPage.js) succeed every time, on the
  // right screen from the start (via window.open()'s own
  // left/top/width/height) rather than needing a later moveTo.
  container.querySelector('[data-action="open-screen"]').addEventListener('click', () => {
    if (!('getScreenDetails' in window && window.isSecureContext)) {
      // No Window Management API in this browser (non-Chromium) --
      // nothing to choose from, so just open/reopen directly.
      if (projectorWindowRef && !projectorWindowRef.closed) projectorWindowRef.close();
      projectorWindowRef = window.open('projector.html', '_blank', 'popup');
      return;
    }

    pickScreen().then((chosen) => {
      if (!chosen) return; // cancelled
      // Switching screens while already live: close the old window
      // first rather than trying to move a fullscreen one (doesn't
      // reliably relocate across browsers). The new window's on-load
      // 'hello' broadcast (js/projectorPage.js) makes the operator
      // panel resend whatever's currently live, so content reappears
      // instantly with no extra work here.
      if (projectorWindowRef && !projectorWindowRef.closed) projectorWindowRef.close();
      // "fullscreen" (Chrome/Edge, with the screen permission the
      // picker already asked for) opens the window directly in full
      // screen on that screen -- no title bar, no bands -- instead of
      // relying on the new page to switch itself afterwards.
      const features = chosen.left !== undefined
        ? `popup,fullscreen,left=${chosen.left},top=${chosen.top},width=${chosen.width},height=${chosen.height}`
        : 'popup,fullscreen';
      projectorWindowRef = window.open('projector.html', '_blank', features);
    });
  });

  // The projector screen has no exit control of its own: it is taken
  // out of full screen, or closed, from here.
  // Hands this click to the projector window so it can go full screen
  // (an installed-app window can't on its own).
  enterFsBtn.addEventListener('click', () => {
    if (!projectorWindowRef || projectorWindowRef.closed) return;
    try {
      projectorWindowRef.postMessage({ event: 'go-fullscreen' }, { targetOrigin: location.origin, delegate: 'fullscreen' });
    } catch {
      projectorWindowRef.postMessage({ event: 'go-fullscreen' }, location.origin);
    }
  });
  container.querySelector('[data-action="exit-fullscreen"]').addEventListener('click', () => {
    channel.postMessage({ event: 'exit-fullscreen' });
  });
  container.querySelector('[data-action="close-screen"]').addEventListener('click', () => {
    channel.postMessage({ event: 'close-screen' });
    if (projectorWindowRef && !projectorWindowRef.closed) projectorWindowRef.close();
  });

  container.querySelector('[data-action="blank"]').addEventListener('click', () => {
    videoPlaying = false;
    videoLoaded = false;
    toggleVideoBtn.disabled = true;
    toggleVideoBtn.textContent = t('projection.pause');
    lastLiveDescriptor = { kind: 'blank' };
    send({ kind: 'blank' });
  });

  modeTabs.forEach((tab) => tab.addEventListener('click', () => { setMode(tab.dataset.modeTab); saveState(); }));

  // Previous / Next for whatever is being run: the tab that's open
  // (Bible verses, song slides, presentation slides), otherwise the
  // kind that is live right now. Same buttons the panels already have,
  // so their own enable/disable rules apply.
  function stepButtons() {
    const kind = currentMode === 'media' ? (mediaKind === 'presentation' ? 'presentation' : null) : currentMode;
    const k = kind === 'schedule' || !kind ? currentPayload?.kind : kind;
    if (k === 'bible') return [prevVerseBtn, nextVerseBtn];
    if (k === 'song') return [prevSlideBtn, nextSlideBtn];
    if (k === 'presentation') return [prevPresentationSlideBtn, nextPresentationSlideBtn];
    return [null, null];
  }
  function step(dir) {
    const btn = stepButtons()[dir < 0 ? 0 : 1];
    if (btn && !btn.disabled) btn.click();
  }
  container.querySelector('[data-action="step-prev"]').addEventListener('click', () => step(-1));
  container.querySelector('[data-action="step-next"]').addEventListener('click', () => step(1));

  // Keyboard and presentation clickers (they send PageUp/PageDown and
  // "b" or "." for a black screen). Ignored while typing in a field.
  function onKey(e) {
    if (!container.isConnected || e.altKey || e.ctrlKey || e.metaKey) return;
    const tag = (e.target.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || e.target.isContentEditable) return;
    if (document.querySelector('.fixed.inset-0:not(.hidden)')) return; // a dialog is open
    const k = e.key;
    if (k === 'ArrowRight' || k === 'PageDown' || k === ' ') { e.preventDefault(); step(1); }
    else if (k === 'ArrowLeft' || k === 'PageUp') { e.preventDefault(); step(-1); }
    else if (k === 'Enter') { if (!sendStagedBtn.disabled) { e.preventDefault(); sendStagedBtn.click(); } }
    else if (k === 'b' || k === 'B' || k === '.') { e.preventDefault(); container.querySelector('[data-action="blank"]').click(); }
    else if (k === 'Escape') { if (stagedPayload) clearStaged(); }
  }
  document.addEventListener('keydown', onKey);

  function setMode(mode) {
    currentMode = mode;
    Object.entries(panels).forEach(([key, el]) => el.classList.toggle('hidden', key !== mode));
    modeTabs.forEach((tab) => {
      const active = tab.dataset.modeTab === mode;
      tab.classList.toggle('is-active', active);
      tab.setAttribute('aria-selected', active ? 'true' : 'false');
    });
  }

  function setMediaKind(kind) {
    mediaKind = kind;
    Object.entries(mediaKindPanels).forEach(([key, el]) => el.classList.toggle('hidden', key !== kind));
    mediaKindBtns.forEach((btn) => {
      const active = btn.dataset.mediaKind === kind;
      btn.className = `proj-chip${active ? ' is-active' : ''}`;
    });
  }
  mediaKindBtns.forEach((btn) => btn.addEventListener('click', () => setMediaKind(btn.dataset.mediaKind)));
  setMediaKind('image');

  function send(payload) {
    if (payload.kind === 'bible' || payload.kind === 'song' || payload.kind === 'countdown') {
      payload = { ...payload, fontScale: currentFontScale };
    }
    currentPayload = payload;
    channel.postMessage({ event: 'show', payload });
    renderNowShowing(payload);

    // Cleared by default on every send(); runScheduleItem re-marks
    // itself live right after this returns (send() is synchronous), so
    // a plain Bible/Song/Image/Video action outside the schedule
    // correctly un-highlights whatever schedule item was live before.
    if (liveScheduleItemId !== null) {
      liveScheduleItemId = null;
      renderScheduleList();
    }
    saveState();
  }

  // The two monitors on the right (Aperçu / À l'écran) are small 16:9
  // copies of the projector: same background (toolbar image, else the
  // category's theme), same text colour, text scaled to the box. Object
  // URLs are cached per Blob (WeakMap) instead of minted on every
  // render, so a long service of PDF slides doesn't keep leaking memory.
  const blobUrls = new WeakMap();
  function blobUrl(blob) {
    if (!blob) return '';
    let url = blobUrls.get(blob);
    if (!url) { url = URL.createObjectURL(blob); blobUrls.set(blob, url); }
    return url;
  }
  function themeFor(kind) {
    const category = kind === 'song' ? 'songs' : kind === 'bible' ? 'bible' : 'media';
    try { return activeThemes[category] || null; } catch { return null; }
  }
  function styleMonitor(el, payload) {
    const theme = payload ? themeFor(payload.kind) : null;
    if (payload && currentBackdropObjectUrl && (payload.kind === 'bible' || payload.kind === 'song' || payload.kind === 'countdown')) {
      el.style.background = `#000 center / cover no-repeat url("${currentBackdropObjectUrl}")`;
    } else if (payload && theme?.background_value && payload.kind !== 'image' && payload.kind !== 'video') {
      el.style.background = theme.background_value;
      if (/^url\(|^https?:/.test(theme.background_value)) el.style.backgroundSize = 'cover';
    } else {
      el.style.background = '';
    }
    el.style.color = theme?.text_color || '';
  }

  function contentPreviewHtml(payload, staged) {
    if (payload.kind === 'bible' || payload.kind === 'song') {
      const scale = Math.min(1.6, Math.max(0.6, payload.fontScale || currentFontScale || 1));
      const long = payload.lines.join(' ').length;
      const size = Math.max(10, Math.min(22, (long > 220 ? 12 : long > 120 ? 14 : 17) * scale));
      return `
        <div class="proj-mon-text" style="font-size:${size}px">${payload.lines.map((l) => `<p>${escapeHtml(l)}</p>`).join('')}</div>
        ${payload.reference ? `<p class="proj-mon-ref">${escapeHtml(payload.reference)}</p>` : ''}
      `;
    }
    if (payload.kind === 'image') {
      return `<img src="${escapeAttr(blobUrl(payload.blob))}" class="absolute inset-0 w-full h-full object-contain" alt="" />`;
    }
    if (payload.kind === 'video') {
      // A staged video hasn't actually started playing yet — only the
      // live "Now Showing" copy of this reflects real playback state.
      const state = staged ? t('projection.videoStagedLabel') : (payload.action === 'pause' ? t('projection.videoPaused') : t('projection.videoPlaying'));
      const thumb = payload.source === 'youtube' && payload.videoId ? `<img src="https://i.ytimg.com/vi/${encodeURIComponent(payload.videoId)}/hqdefault.jpg" class="absolute inset-0 w-full h-full object-cover opacity-60" alt="" onerror="this.remove()">` : '';
      return `${thumb}<p class="relative text-sm font-semibold">🎬 ${escapeHtml(state)}</p>`;
    }
    if (payload.kind === 'presentation') {
      if (payload.backgroundBlob) {
        return `<img src="${escapeAttr(blobUrl(payload.backgroundBlob))}" class="absolute inset-0 w-full h-full object-contain" alt="" />`;
      }
      return `<div class="absolute inset-0 flex items-center justify-center p-4 text-center text-[15px] font-semibold" style="background:${escapeAttr(payload.backgroundColor || '#000')};color:#fff;">${escapeHtml(payload.text || '')}</div>`;
    }
    if (payload.kind === 'countdown') {
      const left = Math.max(0, new Date(payload.endsAt).getTime() - Date.now());
      const mm = String(Math.floor(left / 60000)).padStart(2, '0');
      const ss = String(Math.floor((left % 60000) / 1000)).padStart(2, '0');
      return `<p class="text-xs opacity-80">${escapeHtml(payload.text || '')}</p><p class="text-[28px] font-bold tabular-nums leading-none mt-1">${staged ? '' : `${mm}:${ss}`}</p>${staged ? `<p class="text-xs mt-1">⏱ ${t('projection.countdownRunning')}</p>` : ''}`;
    }
    return '';
  }

  function renderNowShowing(payload) {
    const empty = !payload || payload.kind === 'blank';
    styleMonitor(nowShowingEl, empty ? null : payload);
    nowShowingEl.classList.toggle('is-blank', empty);
    nowShowingEl.innerHTML = empty
      ? `<p class="proj-empty">${payload?.kind === 'blank' ? t('projection.blankShowing') : t('projection.nothingLive')}</p>`
      : contentPreviewHtml(payload, false);
  }

  function renderStagePreview(payload) {
    styleMonitor(previewBoxEl, payload);
    previewBoxEl.innerHTML = !payload
      ? `<p class="proj-empty">${t('projection.nothingStaged')}</p>`
      : contentPreviewHtml(payload, true);
    sendStagedBtn.disabled = !payload;
  }

  // Keep a live countdown's mini copy ticking.
  const monitorTimer = setInterval(() => {
    if (currentPayload?.kind === 'countdown') renderNowShowing(currentPayload);
  }, 1000);

  // --- Text size / backdrop ---

  // Dragging the slider fires dozens of input events a second; send at
  // most one update per animation frame to the projector.
  let fontScaleFrame = 0;
  fontScaleEl.addEventListener('input', () => {
    currentFontScale = Number(fontScaleEl.value) / 100;
    fontScaleValueEl.textContent = `${fontScaleEl.value}%`;
    if (fontScaleFrame) return;
    fontScaleFrame = requestAnimationFrame(() => {
      fontScaleFrame = 0;
      if (currentPayload?.kind === 'bible' || currentPayload?.kind === 'song' || currentPayload?.kind === 'countdown') send(currentPayload); // also saves state
      else saveState();
    });
  });

  // A local file, picked straight from this computer — never uploaded
  // anywhere. Applies immediately (own toolbar thumbnail + sent to the
  // projector right away) and lasts for this session only; nothing
  // persists across a reload, unlike the old cloud-backed backdrop.
  function setBackdropBlob(blob) {
    if (currentBackdropObjectUrl) URL.revokeObjectURL(currentBackdropObjectUrl);
    currentBackdropBlob = blob;
    currentBackdropObjectUrl = blob ? URL.createObjectURL(blob) : null;
    backdropThumbEl.classList.toggle('hidden', !currentBackdropObjectUrl);
    clearBackdropBtn.classList.toggle('hidden', !currentBackdropBlob);
    if (currentBackdropObjectUrl) backdropThumbEl.src = currentBackdropObjectUrl;
    channel.postMessage({ event: 'backdrop', blob: currentBackdropBlob });
    renderNowShowing(currentPayload);
    renderStagePreview(stagedPayload);
  }

  backdropInputEl.addEventListener('change', () => {
    const file = backdropInputEl.files[0];
    if (file) setBackdropBlob(file);
  });

  clearBackdropBtn.addEventListener('click', () => setBackdropBlob(null));

  // --- Bible panel ---

  async function loadBooks() {
    const { data } = await supabase.from('bible_books').select('number, name_en, name_fr').order('number');
    books = data || [];
    voiceAliases = buildBookAliases(books);
    renderBookOptions();
  }

  function renderBookOptions() {
    const isFrench = translationSelectEl.value === 'lsg';
    bookSelectEl.innerHTML = books.map((b) => `<option value="${b.number}">${escapeHtml(isFrench ? b.name_fr : b.name_en)}</option>`).join('');
  }

  // Smart search: type a whole reference in one line ("Mal 3 10",
  // "Malachie 3:10", "mal 3.10") and see it resolve as you go --
  // js/utils/bibleReferenceParser.js does the actual book/chapter/
  // verse splitting; this just renders suggestions/status and commits
  // the final selection the same way the three dropdowns already do
  // (reuses loadBook()/renderVerseOptions()/stageSelectedVerse() as-is,
  // so Preview/Add to Schedule/Next/Previous all keep working
  // unchanged afterward).
  const RECENT_SEARCHES_KEY = 'choir-hub-bible-recent-searches';
  const MAX_RECENT_SEARCHES = 8;
  let pendingNavigation = null; // { bookNumber, chapter, verse } once the typed reference is fully valid
  let smartSearchLoadedBook = null; // which book loadBook() last loaded, so retyping digits doesn't refetch
  let smartSearchRequestSeq = 0; // race guard: a later keystroke's fetch always wins over an earlier one

  function loadRecentSearches() {
    try {
      const raw = localStorage.getItem(RECENT_SEARCHES_KEY);
      return raw ? JSON.parse(raw) : [];
    } catch { return []; }
  }

  function saveRecentSearch(entry) {
    try {
      const existing = loadRecentSearches().filter((r) => !(r.bookNumber === entry.bookNumber && r.chapter === entry.chapter && r.verse === entry.verse));
      existing.unshift(entry);
      localStorage.setItem(RECENT_SEARCHES_KEY, JSON.stringify(existing.slice(0, MAX_RECENT_SEARCHES)));
    } catch { /* localStorage full/unavailable -- recent list is a convenience, not critical */ }
  }

  function currentBookLabel(bookNumber) {
    const b = books.find((x) => x.number === bookNumber);
    if (!b) return `#${bookNumber}`;
    return translationSelectEl.value === 'lsg' ? b.name_fr : b.name_en;
  }

  function renderSuggestionRows(rows) {
    if (rows.length === 0) {
      bookSuggestionsEl.classList.add('hidden');
      bookSuggestionsEl.innerHTML = '';
      return;
    }
    bookSuggestionsEl.classList.remove('hidden');
    bookSuggestionsEl.innerHTML = rows.map((r, i) => `<button type="button" data-row-index="${i}" class="block w-full text-left px-3 py-2 text-sm hover:bg-slate-50">${r.label}</button>`).join('');
    bookSuggestionsEl.querySelectorAll('[data-row-index]').forEach((btn) => {
      btn.addEventListener('click', () => rows[Number(btn.dataset.rowIndex)].onPick());
    });
  }

  function showSmartSearchStatus(message) {
    if (!message) {
      bibleSearchStatusEl.classList.add('hidden');
      bibleSearchStatusEl.textContent = '';
      return;
    }
    bibleSearchStatusEl.classList.remove('hidden');
    bibleSearchStatusEl.textContent = message;
  }

  // Tapping a still-ambiguous book suggestion fills in that book's
  // name and leaves focus in the field for the chapter/verse to
  // continue being typed, rather than jumping anywhere yet -- there's
  // no chapter typed at this point.
  function pickBookForContinuedTyping(book) {
    bookSearchEl.value = `${currentBookLabel(book.number)} `;
    bookSearchEl.focus();
    handleSmartSearchInput();
  }

  async function handleSmartSearchInput() {
    const raw = bookSearchEl.value;
    pendingNavigation = null;

    if (!raw.trim()) {
      showSmartSearchStatus('');
      const recents = loadRecentSearches();
      renderSuggestionRows(recents.map((r) => ({
        label: escapeHtml(r.label),
        onPick: () => commitNavigation(r),
      })));
      return;
    }

    const isFrench = translationSelectEl.value === 'lsg';
    const { matches, book, chapter, verse } = parseReference(books, raw, isFrench);

    if (!book) {
      showSmartSearchStatus('');
      renderSuggestionRows(matches.map((b) => ({
        label: escapeHtml(isFrench ? b.name_fr : b.name_en),
        onPick: () => pickBookForContinuedTyping(b),
      })));
      return;
    }

    const mySeq = ++smartSearchRequestSeq;
    if (smartSearchLoadedBook !== book.number) {
      showSmartSearchStatus(t('common.loading'));
      renderSuggestionRows([]);
      bookSelectEl.value = String(book.number);
      await loadBook();
      if (mySeq !== smartSearchRequestSeq) return; // superseded by a newer keystroke
      smartSearchLoadedBook = book.number;
    }

    const chapters = [...new Set(bookVerses.map((v) => v.chapter))];
    const maxChapter = chapters.length ? Math.max(...chapters) : 0;

    if (chapter === null) {
      showSmartSearchStatus('');
      renderSuggestionRows([{
        label: `&rarr; ${escapeHtml(currentBookLabel(book.number))}`,
        onPick: () => commitNavigation({ bookNumber: book.number, chapter: 1, verse: null, label: currentBookLabel(book.number) }),
      }]);
      return;
    }

    if (chapter > maxChapter) {
      showSmartSearchStatus(t('projection.smartSearchChapterOutOfRange', { book: currentBookLabel(book.number), max: maxChapter }));
      renderSuggestionRows([]);
      return;
    }

    const versesInChapter = bookVerses.filter((v) => v.chapter === chapter).map((v) => v.verse);
    const maxVerse = versesInChapter.length ? Math.max(...versesInChapter) : 0;

    if (verse === null) {
      showSmartSearchStatus('');
      renderSuggestionRows([{
        label: `&rarr; ${escapeHtml(currentBookLabel(book.number))} ${chapter}`,
        onPick: () => commitNavigation({ bookNumber: book.number, chapter, verse: null, label: `${currentBookLabel(book.number)} ${chapter}` }),
      }]);
      return;
    }

    if (!versesInChapter.includes(verse)) {
      showSmartSearchStatus(t('projection.smartSearchVerseOutOfRange', { book: currentBookLabel(book.number), chapter, max: maxVerse }));
      renderSuggestionRows([]);
      return;
    }

    showSmartSearchStatus('');
    const label = `${currentBookLabel(book.number)} ${chapter}:${verse}`;
    pendingNavigation = { bookNumber: book.number, chapter, verse, label };
    renderSuggestionRows([{ label: `&rarr; ${escapeHtml(label)}`, onPick: () => commitNavigation(pendingNavigation) }]);
  }

  async function commitNavigation({ bookNumber, chapter, verse, label }) {
    bookSelectEl.value = String(bookNumber);
    if (smartSearchLoadedBook !== bookNumber) {
      await loadBook();
      smartSearchLoadedBook = bookNumber;
    }
    const chapters = [...new Set(bookVerses.map((v) => v.chapter))];
    const resolvedChapter = chapter && chapters.includes(chapter) ? chapter : chapters[0];
    chapterSelectEl.value = String(resolvedChapter);
    renderVerseOptions();
    const versesInChapter = bookVerses.filter((v) => v.chapter === resolvedChapter).map((v) => v.verse);
    const resolvedVerse = verse && versesInChapter.includes(verse) ? verse : versesInChapter[0];
    verseSelectEl.value = String(resolvedVerse);
    stageSelectedVerse();

    saveRecentSearch({
      bookNumber, chapter: resolvedChapter, verse: resolvedVerse,
      label: label || `${currentBookLabel(bookNumber)} ${resolvedChapter}:${resolvedVerse}`,
    });

    bookSearchEl.value = '';
    pendingNavigation = null;
    showSmartSearchStatus('');
    bookSuggestionsEl.classList.add('hidden');
  }

  bookSearchEl.addEventListener('input', () => { handleSmartSearchInput(); });
  bookSearchEl.addEventListener('focus', () => handleSmartSearchInput());
  bookSearchEl.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    if (pendingNavigation) commitNavigation(pendingNavigation);
  });
  // On document, not just the input, so clicking anywhere outside
  // closes the suggestion list — removed again in destroy() below, so
  // repeated visits to this panel (it's rebuilt fresh every time) don't
  // stack up one of these forever.
  function closeSuggestionsOnOutsideClick(e) {
    if (!bookSearchEl.contains(e.target) && !bookSuggestionsEl.contains(e.target)) bookSuggestionsEl.classList.add('hidden');
  }
  document.addEventListener('click', closeSuggestionsOnOutsideClick);

  async function loadBook() {
    const bookNumber = Number(bookSelectEl.value);
    if (!bookNumber) return;
    verseSelectEl.disabled = true;
    projectVerseBtn.disabled = true;

    // Supabase's default PostgREST row cap (1000) would otherwise
    // silently truncate any book past that many verses -- Psalms
    // (2461-2527 verses depending on translation) is the only book big
    // enough to hit this, cutting it off right around chapter 66-67.
    // Paginate the same way bibleImportTool.js's own
    // fetchBookVerseCounts() already does for the same reason.
    const pageSize = 1000;
    let data = [];
    let error = null;
    for (let from = 0; ; from += pageSize) {
      const { data: page, error: pageError } = await supabase
        .from('bible_verses')
        .select('chapter, verse, text')
        .eq('translation', translationSelectEl.value)
        .eq('book_number', bookNumber)
        .order('chapter')
        .order('verse')
        .range(from, from + pageSize - 1);
      if (pageError) { error = pageError; break; }
      data = data.concat(page || []);
      if (!page || page.length < pageSize) break;
    }

    if (error || !data || data.length === 0) {
      bookVerses = [];
      chapterSelectEl.innerHTML = '';
      verseSelectEl.innerHTML = `<option>${t('projection.bibleNotImported')}</option>`;
      return;
    }

    bookVerses = data;
    const chapters = [...new Set(bookVerses.map((v) => v.chapter))];
    chapterSelectEl.innerHTML = chapters.map((c) => `<option value="${c}">${t('projection.chapterN', { n: c })}</option>`).join('');
    renderVerseOptions();
    projectVerseBtn.disabled = false;
  }

  function renderVerseOptions() {
    const chapter = Number(chapterSelectEl.value);
    const verses = bookVerses.filter((v) => v.chapter === chapter);
    verseSelectEl.disabled = false;
    verseSelectEl.innerHTML = verses.map((v) => `<option value="${v.verse}">${t('projection.verseN', { n: v.verse })}</option>`).join('');
  }

  // "Project" now stages, same as everywhere else — Next/Previous stay
  // immediate, since they're a deliberate step through an already-live
  // passage, not a fresh jump.
  function stageSelectedVerse() {
    const chapter = Number(chapterSelectEl.value);
    const verse = Number(verseSelectEl.value);
    const idx = bookVerses.findIndex((v) => v.chapter === chapter && v.verse === verse);
    if (idx === -1) return;
    const v = bookVerses[idx];
    const bookLabel = bookSelectEl.options[bookSelectEl.selectedIndex]?.textContent || '';
    stagedKind = 'bible';
    stagedBibleIndex = idx;
    stagedPayload = { kind: 'bible', reference: `${bookLabel} ${v.chapter}:${v.verse}`, lines: [v.text] };
    renderStagePreview(stagedPayload);
  }

  function projectVerseAt(idx) {
    if (idx < 0 || idx >= bookVerses.length) return;
    verseIndex = idx;
    const v = bookVerses[idx];
    chapterSelectEl.value = String(v.chapter);
    renderVerseOptions();
    verseSelectEl.value = String(v.verse);
    const bookLabel = bookSelectEl.options[bookSelectEl.selectedIndex]?.textContent || '';
    lastLiveDescriptor = { kind: 'bible', translation: translationSelectEl.value, bookNumber: Number(bookSelectEl.value), chapter: v.chapter, verse: v.verse };
    send({ kind: 'bible', reference: `${bookLabel} ${v.chapter}:${v.verse}`, lines: [v.text] });
  }

  translationSelectEl.addEventListener('change', () => { renderBookOptions(); loadBook(); });
  bookSelectEl.addEventListener('change', loadBook);
  chapterSelectEl.addEventListener('change', renderVerseOptions);
  projectVerseBtn.addEventListener('click', stageSelectedVerse);
  prevVerseBtn.addEventListener('click', () => projectVerseAt(verseIndex - 1));
  nextVerseBtn.addEventListener('click', () => projectVerseAt(verseIndex + 1));

  // Jumps the Bible panel's own selection to an arbitrary reference
  // (not necessarily the book already loaded) and sends it live --
  // used by the voice-detected suggestion's "Show" button below.
  async function goLiveToBibleVerse(bookNumber, chapter, verse) {
    bookSelectEl.value = String(bookNumber);
    await loadBook();
    const idx = bookVerses.findIndex((v) => v.chapter === chapter && v.verse === verse);
    if (idx === -1) { window.alert(t('projection.voiceNotFound')); return; }
    projectVerseAt(idx);
  }

  // --- Voice-detected verse suggestions ---
  // Opt-in only (see utils/voiceVerseDetector.js) -- listening never
  // starts on its own, and a detected reference only ever raises a
  // one-tap suggestion here, never broadcasts by itself. Hidden
  // entirely on unsupported browsers (Firefox/Safari), same pattern
  // as the local-folder button.
  if (voiceSupported()) {
    voiceControlsEl.classList.remove('hidden');
    voiceControlsEl.classList.add('flex');
    voiceLangSelectEl.value = translationSelectEl.value === 'web' ? 'en-US' : 'fr-CA';
    const voiceHeardEl = container.querySelector('[data-el="voice-heard"]');
    const showHeard = (status, text) => {
      if (status === 'stopped') { voiceHeardEl.classList.add('hidden'); return; }
      voiceHeardEl.classList.remove('hidden');
      const label = status === 'reconnecting' ? t('projection.voiceReconnecting') : t('projection.voiceHeard');
      voiceHeardEl.textContent = text ? `${label} « ${text} »` : label;
    };
    let voiceStatus = 'stopped';

    const renderVoiceSuggestion = () => {
      if (!voiceSuggestion) {
        voiceSuggestionEl.classList.add('hidden');
        voiceSuggestionEl.classList.remove('flex');
        return;
      }
      const isFrench = translationSelectEl.value === 'lsg';
      const book = books.find((b) => b.number === voiceSuggestion.bookNumber);
      const bookLabel = book ? (isFrench ? book.name_fr : book.name_en) : `#${voiceSuggestion.bookNumber}`;
      voiceSuggestionTextEl.textContent = t('projection.voiceDetected', { reference: `${bookLabel} ${voiceSuggestion.chapter}:${voiceSuggestion.verse}` });
      voiceSuggestionEl.classList.remove('hidden');
      voiceSuggestionEl.classList.add('flex');
    };

    const setListeningButtonState = (listening) => {
      voiceToggleBtn.textContent = `🎤 ${listening ? t('projection.voiceListening') : t('projection.voiceListen')}`;
      voiceToggleBtn.classList.toggle('bg-red-600', listening);
      voiceToggleBtn.classList.toggle('text-white', listening);
      voiceToggleBtn.classList.toggle('bg-slate-100', !listening);
      voiceToggleBtn.classList.toggle('text-slate-700', !listening);
    };

    const startVoiceListening = () => {
      voiceDetector?.stop();
      voiceDetector = createVoiceVerseDetector({
        lang: voiceLangSelectEl.value,
        getAliases: () => voiceAliases,
        onDetect: (match) => { voiceSuggestion = match; renderVoiceSuggestion(); },
        onHeard: (text) => { if (voiceStatus !== 'stopped') showHeard('listening', text.split(/\s+/).slice(-14).join(' ')); },
        onStatus: (status) => { voiceStatus = status; if (status !== 'listening') showHeard(status, ''); else if (voiceHeardEl.classList.contains('hidden')) showHeard('listening', ''); },
        onError: (code) => {
          setListeningButtonState(false);
          const key = code === 'not-allowed' ? 'projection.voiceMicDenied'
            : code === 'audio-capture' ? 'projection.voiceNoMic'
              : code === 'network' ? 'projection.voiceNetwork' : 'projection.voiceStopped';
          window.alert(t(key));
        },
      });
      voiceDetector.start();
      setListeningButtonState(true);
    };

    const stopVoiceListening = () => {
      voiceDetector?.stop();
      setListeningButtonState(false);
    };

    voiceToggleBtn.addEventListener('click', () => {
      if (voiceDetector?.isListening()) stopVoiceListening();
      else startVoiceListening();
    });

    // Switching language while live just restarts recognition with
    // the new one -- there's no in-place way to change Chrome's
    // SpeechRecognition.lang on a running session.
    voiceLangSelectEl.addEventListener('change', () => {
      if (voiceDetector?.isListening()) { stopVoiceListening(); startVoiceListening(); }
    });

    voiceShowBtn.addEventListener('click', async () => {
      if (!voiceSuggestion) return;
      const { bookNumber, chapter, verse } = voiceSuggestion;
      voiceSuggestion = null;
      renderVoiceSuggestion();
      await goLiveToBibleVerse(bookNumber, chapter, verse);
    });

    voiceDismissBtn.addEventListener('click', () => { voiceSuggestion = null; renderVoiceSuggestion(); });
  }

  // --- Song panel ---
  // Full list loaded once and filtered client-side (rather than a
  // search-only results dropdown) so the whole repertoire is always
  // browsable, and every stanza renders as its own jump-to button (not
  // just Next/Previous) so the operator can snap straight back to
  // verse 1 when the choir repeats it, without stepping through
  // everything in between.

  // Songs live in the database (shared with the Choir and every
  // computer). When a local media folder is connected, the whole
  // library is also copied there, so a service without internet still
  // has every song; without internet the list comes from that copy.
  async function loadSongList() {
    let rows = null;
    try {
      const { data, error } = await supabase.from('songs').select('id, title, lyrics').order('title');
      if (error) throw error;
      rows = data || [];
      songsFromLocalCopy = false;
      if (localFolderHandle && rows.length) localMediaStore.cacheSongs(localFolderHandle, rows).catch(() => {});
    } catch {
      rows = null;
    }
    if (!rows && localFolderHandle) {
      const cache = await localMediaStore.readSongsCache(localFolderHandle).catch(() => ({}));
      rows = Object.values(cache).sort((a, b) => String(a.title).localeCompare(String(b.title)));
      songsFromLocalCopy = rows.length > 0;
    }
    allSongs = rows || [];
    renderSongList(allSongs);
  }

  function renderSongList(rows) {
    if (rows.length === 0) {
      songListEl.innerHTML = `<p class="text-sm text-slate-400 px-3 py-2">${t('projection.noSongsYet')}</p>`;
      return;
    }
    songListEl.innerHTML = (songsFromLocalCopy ? `<p class="text-xs text-amber-700 bg-amber-50 px-3 py-1.5">${t('projection.songsLocalCopy')}</p>` : '') + rows.map((r) => `<button type="button" data-song-id="${r.id}" class="block w-full text-left px-3 py-2 text-sm hover:bg-slate-50">${escapeHtml(r.title)}</button>`).join('');
    songListEl.querySelectorAll('[data-song-id]').forEach((btn) => {
      btn.addEventListener('click', () => selectSong(btn.dataset.songId, rows.find((r) => r.id === btn.dataset.songId).title));
    });
  }

  songSearchEl.addEventListener('input', () => {
    const query = songSearchEl.value.trim().toLowerCase();
    renderSongList(query ? allSongs.filter((s) => s.title.toLowerCase().includes(query)) : allSongs);
  });

  // Opens the exact same admin editor Choir's own song library uses
  // (js/components/songCreatorModal.js) -- not a separate, lighter
  // "quick add" -- a song created here is a real `songs` row,
  // immediately usable from Choir's side too. Saving re-loads the
  // list and jumps straight to the new song so the operator can start
  // projecting it without a second trip through search.
  const songCreatorModal = createSongCreatorModal({
    supabase,
    onCreated: async (song) => {
      await loadSongList();
      selectSong(song.id, song.title);
    },
  });
  container.querySelector('[data-action="new-song"]').addEventListener('click', () => songCreatorModal.open());

  // --- Themes ---
  // Cloud-stored (unlike local-only Image/Video/Presentation) -- tiny
  // rows, same for every operator/computer on this tenant. "Use" sets
  // the active theme for the rest of THIS session (broadcast right
  // away); "Set as default" additionally persists it so future
  // sessions start with it already active.
  let activeThemes = { songs: null, bible: null, media: null };

  function broadcastTheme(category, theme) {
    activeThemes[category] = theme;
    channel.postMessage({ event: 'theme', category, theme });

    // A theme now carries its own text size -- applying one (Use/Set
    // default, or the initial default load) moves the shared
    // font-scale slider to match, same as if the operator had dragged
    // it there themselves. Only Bible/Song actually render through
    // that slider (fontSizeFor()) today -- Media's countdown/
    // presentation text isn't scale-driven yet.
    const kindForCategory = category === 'songs' ? 'song' : category === 'bible' ? 'bible' : null;
    if (kindForCategory && theme.font_scale) {
      currentFontScale = theme.font_scale;
      fontScaleEl.value = String(Math.round(theme.font_scale * 100));
      fontScaleValueEl.textContent = `${fontScaleEl.value}%`;
      if (currentPayload?.kind === kindForCategory) send(currentPayload);
      else saveState();
    }
  }

  const themeModal = createProjectionThemeModal({
    supabase,
    onThemeChanged: (category, theme) => broadcastTheme(category, theme),
  });
  container.querySelector('[data-action="open-themes"]').addEventListener('click', () => themeModal.open());

  themeModal.getDefaultThemes().then((defaults) => {
    Object.entries(defaults).forEach(([category, theme]) => broadcastTheme(category, theme));
  });

  async function selectSong(songId, title) {
    let lyrics = allSongs.find((s) => s.id === songId)?.lyrics ?? null;
    try {
      if (lyrics == null) {
        const { data, error } = await supabase.from('songs').select('lyrics').eq('id', songId).single();
        if (error) throw error;
        lyrics = data?.lyrics;
      }
    } catch {
      // No connectivity (or some other fetch failure) -- fall back to
      // whatever was cached locally the last time this song was shown.
      // See cacheCurrentSongIfPossible() below for how it got there.
      if (localFolderHandle) {
        const cache = await localMediaStore.readSongsCache(localFolderHandle);
        lyrics = cache[songId]?.lyrics ?? null;
      }
    }
    songTitle = title;
    selectedSongId = songId;
    currentSongLyrics = lyrics || '';
    songSlides = splitLyricsIntoSlides(lyrics);

    songSelectedEl.textContent = t('projection.selectedSong', { title });
    scheduleSongBtn.classList.remove('hidden');
    slideIndex = -1;
    // A stanza staged from the previous song no longer means anything
    // once the song itself changes.
    if (stagedKind === 'song') clearStaged();
    renderSlideGrid();

    const hasSlides = songSlides.length > 0;
    prevSlideBtn.disabled = true;
    nextSlideBtn.disabled = !hasSlides;
    slidePositionEl.textContent = hasSlides ? '' : t('projection.songHasNoLyrics');
  }

  // A grid of jump-anywhere targets is easy to mis-click mid-service —
  // a single click only STAGES a slide into the Preview box (so you
  // can read it before it's in front of the congregation); it only
  // goes live via the "Send to Live" button, or a double-click as a
  // one-step shortcut once you trust the click. Next/Previous stay
  // immediate — they're a much more deliberate, linear action.
  function renderSlideGrid() {
    slideGridEl.innerHTML = songSlides.map((lines, idx) => `
      <button type="button" data-slide-idx="${idx}" title="${escapeHtml(lines[0] || '')}"
              class="w-9 h-9 rounded-lg text-sm font-medium border ${
                idx === slideIndex ? 'bg-emerald-600 text-white border-emerald-600'
                : idx === stagedSlideIndex ? 'bg-indigo-100 text-indigo-700 border-indigo-400'
                : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
              }">
        ${idx + 1}
      </button>
    `).join('');
    slideGridEl.querySelectorAll('[data-slide-idx]').forEach((btn) => {
      const idx = Number(btn.dataset.slideIdx);
      btn.addEventListener('click', () => stageSlideAt(idx));
      btn.addEventListener('dblclick', () => { stageSlideAt(idx); sendStaged(); });
    });
  }

  function clearStaged() {
    stagedKind = null;
    stagedPayload = null;
    stagedBibleIndex = -1;
    stagedSlideIndex = -1;
    stagedPresentationSlideIndex = -1;
    renderStagePreview(null);
  }

  function stageSlideAt(idx) {
    if (idx < 0 || idx >= songSlides.length) return;
    stagedKind = 'song';
    stagedSlideIndex = idx;
    stagedPayload = { kind: 'song', reference: songTitle, lines: songSlides[idx] };
    renderSlideGrid();
    renderStagePreview(stagedPayload);
  }

  // The one action behind the arrow between Preview and Now Showing —
  // routes to whichever tab actually staged something, since Bible and
  // Song need their own dropdowns/grid re-synced (not just a broadcast),
  // while Image/Video go out close to as-is.
  function sendStaged() {
    if (!stagedPayload) return;

    if (stagedKind === 'bible') {
      projectVerseAt(stagedBibleIndex);
    } else if (stagedKind === 'song') {
      projectSlideAt(stagedSlideIndex);
    } else if (stagedKind === 'image') {
      lastLiveDescriptor = { kind: 'image' };
      send({ kind: 'image', blob: stagedPayload.blob });
    } else if (stagedKind === 'video') {
      videoLoaded = true;
      videoPlaying = true;
      projectVideoBtn.disabled = false;
      toggleVideoBtn.disabled = false;
      toggleVideoBtn.textContent = t('projection.pause');
      lastLiveDescriptor = { kind: 'video' };
      send(buildVideoPlayPayload());
    } else if (stagedKind === 'presentation') {
      projectPresentationSlideAt(stagedPresentationSlideIndex);
    }

    clearStaged();
    renderSlideGrid();
  }

  sendStagedBtn.addEventListener('click', sendStaged);

  function projectSlideAt(idx) {
    if (idx < 0 || idx >= songSlides.length) return;
    slideIndex = idx;
    renderSlideGrid();
    prevSlideBtn.disabled = idx === 0;
    nextSlideBtn.disabled = idx === songSlides.length - 1;
    slidePositionEl.textContent = t('projection.slideOf', { current: idx + 1, total: songSlides.length });
    lastLiveDescriptor = { kind: 'song', songId: selectedSongId, songTitle, slideIndex: idx };
    send({ kind: 'song', reference: songTitle, lines: songSlides[idx] });
    cacheCurrentSongIfPossible();
  }

  // Any song (Choir-added or added here via "+ New Song") gets cached
  // to the local folder the first time it's actually sent live, not
  // just selected -- a read-through cache so a later service with no
  // connectivity can still pull up a previously-shown song from disk
  // instead of Supabase. No-op when no local folder is set up.
  function cacheCurrentSongIfPossible() {
    if (!localFolderHandle || !selectedSongId || !currentSongLyrics) return;
    localMediaStore.cacheSong(localFolderHandle, { id: selectedSongId, title: songTitle, lyrics: currentSongLyrics });
  }

  prevSlideBtn.addEventListener('click', () => projectSlideAt(slideIndex - 1));
  nextSlideBtn.addEventListener('click', () => projectSlideAt(slideIndex + 1));

  // --- Image panel ---
  // A local file, read straight from this computer — never uploaded.
  // Sent to the projector as the actual file (a Blob, structured-
  // cloned over the BroadcastChannel), which mints its own local
  // preview from it; nothing here ever becomes a URL on any server.

  // Every file picked gets ADDED to the library (folder-backed or
  // in-memory, see renderImageLibrary above) -- picking a new one
  // never discards the previous ones, only the live preview/staged
  // pick moves to whichever was picked last.
  imageInputEl.addEventListener('change', async () => {
    const files = Array.from(imageInputEl.files || []);
    if (files.length === 0) return;
    for (const file of files) {
      if (localFolderHandle) {
        await localMediaStore.saveFile(localFolderHandle, file);
      } else {
        memoryImageItems = memoryImageItems.filter((i) => i.name !== file.name);
        memoryImageItems.push({ name: file.name, blob: file });
      }
    }
    selectImageFile(files[files.length - 1]);
    imageInputEl.value = ''; // so picking the same filename again later still fires 'change'
    renderImageLibrary();
  });

  projectImageBtn.addEventListener('click', () => {
    if (!pendingImageBlob) return;
    stagedKind = 'image';
    stagedPayload = { kind: 'image', blob: pendingImageBlob };
    renderStagePreview(stagedPayload);
  });

  // --- Video panel ---

  container.querySelector('[data-action="load-youtube"]').addEventListener('click', () => {
    const videoId = extractYouTubeId(youtubeInputEl.value.trim());
    if (!videoId) { window.alert(t('projection.invalidYoutubeUrl')); return; }
    pendingVideo = { source: 'youtube', videoId };
    pendingVideoBlob = null;
    videoSelectedEl.textContent = t('projection.videoReady');
    projectVideoBtn.disabled = false;
    videoListIndex = -1;
    showVideoBar();
  });

  // Same "add, never replace" behavior as the image input above.
  videoInputEl.addEventListener('change', async () => {
    const files = Array.from(videoInputEl.files || []);
    if (files.length === 0) return;
    for (const file of files) {
      if (localFolderHandle) {
        await localMediaStore.saveFile(localFolderHandle, file);
      } else {
        memoryVideoItems = memoryVideoItems.filter((i) => i.name !== file.name);
        memoryVideoItems.push({ name: file.name, blob: file });
      }
    }
    videoInputEl.value = '';
    await renderVideoLibrary();
    const last = files[files.length - 1];
    selectVideoFile(last, videoListItems.find((i) => i.name === last.name));
  });

  function buildVideoPlayPayload() {
    if (pendingVideo.source === 'youtube') return { kind: 'video', action: 'play', source: 'youtube', videoId: pendingVideo.videoId };
    return { kind: 'video', action: 'play', source: 'file', blob: pendingVideoBlob };
  }

  projectVideoBtn.addEventListener('click', () => {
    if (!pendingVideo) return;
    stagedKind = 'video';
    stagedPayload = buildVideoPlayPayload();
    renderStagePreview(stagedPayload);
  });

  toggleVideoBtn.addEventListener('click', () => {
    if (!videoLoaded) return;
    videoPlaying = !videoPlaying;
    toggleVideoBtn.textContent = videoPlaying ? t('projection.pause') : t('projection.resume');
    // No blob needed here — the projector already has the video
    // loaded locally, a pause/resume is just an instruction, not new
    // content to hand over.
    send({ kind: 'video', action: videoPlaying ? 'resume' : 'pause', source: pendingVideo.source, videoId: pendingVideo.videoId });
  });

  // --- Presentation panel ---
  // Same click-to-stage/double-click-to-go-live grid pattern as Songs
  // (renderSlideGrid), generalized to a hand-built/imported slide deck
  // instead of a lyrics split. Persisted to the local folder (if one's
  // connected) the same way Image/Video are -- see
  // savePresentationState()/restorePresentationState() below.

  function newSlideId() {
    return (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);
  }

  // Writes the whole deck to disk: each slide's own background image
  // (if any) as its own file named by the slide's stable id (so
  // re-saving after an edit overwrites it in place rather than piling
  // up a new file every time), plus a JSON manifest referencing those
  // filenames (a Blob itself can't go in JSON). No-op without a
  // connected folder -- same "local file, nothing persists without a
  // folder" tradeoff as Image/Video.
  async function savePresentationState() {
    if (!localFolderHandle) return;
    const manifest = [];
    for (const slide of presentationSlides) {
      let backgroundImageName = null;
      if (slide.backgroundBlob) {
        const ext = slide.backgroundBlob.type === 'image/jpeg' ? 'jpg' : 'png';
        backgroundImageName = `presentation-${slide.id}.${ext}`;
        await localMediaStore.saveFile(localFolderHandle, new File([slide.backgroundBlob], backgroundImageName, { type: slide.backgroundBlob.type || 'image/png' }));
      }
      manifest.push({ id: slide.id, text: slide.text, backgroundColor: slide.backgroundColor, backgroundImageName });
    }
    await localMediaStore.savePresentationDeck(localFolderHandle, manifest);
  }

  async function restorePresentationState() {
    if (!localFolderHandle) return;
    const manifest = await localMediaStore.readPresentationDeck(localFolderHandle);
    if (!manifest) return;
    presentationSlides = [];
    for (const entry of manifest) {
      let backgroundBlob = null;
      if (entry.backgroundImageName) {
        try { backgroundBlob = await localMediaStore.readFile(localFolderHandle, entry.backgroundImageName); } catch { backgroundBlob = null; }
      }
      presentationSlides.push({ id: entry.id || newSlideId(), text: entry.text, backgroundColor: entry.backgroundColor, backgroundBlob });
    }
    renderPresentationSlideGrid();
  }

  function renderPresentationSlideGrid() {
    presentationSlideGridEl.innerHTML = presentationSlides.map((slide, idx) => `
      <button type="button" data-pres-slide-idx="${idx}" title="${escapeAttr((slide.text || '').slice(0, 60))}"
              class="w-9 h-9 rounded-lg text-sm font-medium border ${
                idx === presentationSlideIndex ? 'bg-emerald-600 text-white border-emerald-600'
                : idx === stagedPresentationSlideIndex ? 'bg-indigo-100 text-indigo-700 border-indigo-400'
                : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
              }">
        ${idx + 1}
      </button>
    `).join('');
    presentationSlideGridEl.querySelectorAll('[data-pres-slide-idx]').forEach((btn) => {
      const idx = Number(btn.dataset.presSlideIdx);
      btn.addEventListener('click', () => { stagePresentationSlideAt(idx); openPresentationEditor(idx); });
      btn.addEventListener('dblclick', () => { stagePresentationSlideAt(idx); sendStaged(); });
    });
    prevPresentationSlideBtn.disabled = presentationSlideIndex <= 0;
    nextPresentationSlideBtn.disabled = presentationSlideIndex === -1 || presentationSlideIndex >= presentationSlides.length - 1;
  }

  function stagePresentationSlideAt(idx) {
    if (idx < 0 || idx >= presentationSlides.length) return;
    stagedKind = 'presentation';
    stagedPresentationSlideIndex = idx;
    const slide = presentationSlides[idx];
    stagedPayload = { kind: 'presentation', text: slide.text, backgroundColor: slide.backgroundColor, backgroundBlob: slide.backgroundBlob };
    renderPresentationSlideGrid();
    renderStagePreview(stagedPayload);
  }

  function projectPresentationSlideAt(idx) {
    if (idx < 0 || idx >= presentationSlides.length) return;
    presentationSlideIndex = idx;
    const slide = presentationSlides[idx];
    // Not DB-restorable (may carry a local Blob) -- same "local media
    // lost on reload" notice as Image/Video, see the restore block below.
    lastLiveDescriptor = { kind: 'presentation' };
    renderPresentationSlideGrid();
    send({ kind: 'presentation', text: slide.text, backgroundColor: slide.backgroundColor, backgroundBlob: slide.backgroundBlob });
  }

  function openPresentationEditor(idx) {
    presentationEditIndex = idx;
    const slide = presentationSlides[idx];
    presentationEditorEl.classList.remove('hidden');
    slideTextInputEl.value = slide.text || '';
    slideColorInputEl.value = slide.backgroundColor || '#000000';
  }

  function refreshStagedPresentationPreview() {
    if (stagedPresentationSlideIndex !== presentationEditIndex) return;
    stagePresentationSlideAt(presentationEditIndex);
  }

  slideTextInputEl.addEventListener('input', () => {
    if (presentationEditIndex === -1) return;
    presentationSlides[presentationEditIndex].text = slideTextInputEl.value;
    refreshStagedPresentationPreview();
    savePresentationState();
  });

  slideColorInputEl.addEventListener('input', () => {
    if (presentationEditIndex === -1) return;
    presentationSlides[presentationEditIndex].backgroundColor = slideColorInputEl.value;
    refreshStagedPresentationPreview();
    savePresentationState();
  });

  slideImageInputEl.addEventListener('change', () => {
    if (presentationEditIndex === -1) return;
    const file = slideImageInputEl.files[0];
    if (!file) return;
    presentationSlides[presentationEditIndex].backgroundBlob = file;
    slideImageInputEl.value = '';
    refreshStagedPresentationPreview();
    savePresentationState();
  });

  container.querySelector('[data-action="delete-slide"]').addEventListener('click', async () => {
    if (presentationEditIndex === -1) return;
    const [removed] = presentationSlides.splice(presentationEditIndex, 1);
    presentationEditIndex = -1;
    presentationEditorEl.classList.add('hidden');
    if (stagedPresentationSlideIndex >= presentationSlides.length) stagedPresentationSlideIndex = -1;
    if (presentationSlideIndex >= presentationSlides.length) presentationSlideIndex = presentationSlides.length - 1;
    renderPresentationSlideGrid();
    await savePresentationState();
    // Clean up the orphaned background file (if any) now that the
    // manifest no longer references it -- otherwise the folder just
    // accumulates dead files every time a slide with an image is removed.
    if (removed?.backgroundBlob && localFolderHandle) {
      const ext = removed.backgroundBlob.type === 'image/jpeg' ? 'jpg' : 'png';
      await localMediaStore.deleteFile(localFolderHandle, `presentation-${removed.id}.${ext}`).catch(() => {});
    }
  });

  container.querySelector('[data-action="add-slide"]').addEventListener('click', () => {
    presentationSlides.push({ id: newSlideId(), text: '', backgroundColor: '#000000', backgroundBlob: null });
    renderPresentationSlideGrid();
    openPresentationEditor(presentationSlides.length - 1);
    savePresentationState();
  });

  pdfInputEl.addEventListener('change', async () => {
    const file = pdfInputEl.files[0];
    if (!file) return;
    pdfInputEl.value = '';
    const slides = await extractPdfPagesAsSlides(file);
    presentationSlides.push(...slides);
    renderPresentationSlideGrid();
    await savePresentationState();
  });

  pptxInputEl.addEventListener('change', async () => {
    const file = pptxInputEl.files[0];
    if (!file) return;
    pptxInputEl.value = '';
    const texts = await extractPptxSlideTexts(file);
    texts.forEach((text) => presentationSlides.push({ id: newSlideId(), text, backgroundColor: '#000000', backgroundBlob: null }));
    renderPresentationSlideGrid();
    await savePresentationState();
  });

  prevPresentationSlideBtn.addEventListener('click', () => projectPresentationSlideAt(presentationSlideIndex - 1));
  nextPresentationSlideBtn.addEventListener('click', () => projectPresentationSlideAt(presentationSlideIndex + 1));

  renderPresentationSlideGrid();

  // --- Countdown panel ---
  // Broadcasts an absolute end timestamp, not a relative "seconds
  // left" counter, so projectorPage.js can recompute the remaining
  // time from endsAt - Date.now() on every tick -- naturally immune
  // to a projector-side reload (its own `hello` reconnect resends
  // this same payload verbatim) with no special-cased recovery.

  container.querySelector('[data-action="start-countdown"]').addEventListener('click', () => {
    const text = countdownTextInputEl.value.trim();
    const minutes = Number(countdownMinutesInputEl.value);
    if (!minutes || minutes <= 0) return;
    const endsAt = new Date(Date.now() + minutes * 60000).toISOString();
    lastLiveDescriptor = { kind: 'countdown', text, endsAt };
    send({ kind: 'countdown', text, endsAt });
  });

  // --- Schedule ---
  // Plan a service's Bible verses/songs in advance (via each tab's "+
  // Add to Schedule" button), then during the live service just click
  // down the list. Image/Video aren't schedulable — a local file only
  // exists in this tab's memory at the moment it's picked, so there's
  // no stable link to store days ahead the way a verse reference or a
  // song id is. One schedule per calendar date (sql/077); nothing is
  // saved to the DB until the first item is actually added, so just
  // browsing dates doesn't litter the table with empty rows.

  let currentScheduleId = null;
  let scheduleItems = []; // [{id, position, kind, label, payload}], ordered

  function todayLocalDate() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  scheduleDateEl.value = todayLocalDate();
  scheduleDateEl.addEventListener('change', () => loadSchedule(scheduleDateEl.value));

  async function loadSchedule(date) {
    scheduleListEl.innerHTML = `<p class="text-sm text-slate-500">${t('common.loading')}</p>`;

    const { data: existing } = await supabase.from('projection_schedules').select('id').eq('service_date', date).maybeSingle();
    if (!existing) {
      currentScheduleId = null;
      scheduleItems = [];
      renderScheduleList();
      return;
    }

    currentScheduleId = existing.id;
    const { data } = await supabase.from('projection_schedule_items').select('id, position, kind, label, payload').eq('schedule_id', existing.id).order('position');
    scheduleItems = data || [];
    renderScheduleList();
  }

  async function ensureScheduleId() {
    if (currentScheduleId) return currentScheduleId;
    const { data, error } = await supabase.from('projection_schedules')
      .upsert({ service_date: scheduleDateEl.value, updated_at: new Date().toISOString() }, { onConflict: 'tenant_id,service_date' })
      .select('id')
      .single();
    if (error) { window.alert(t('projection.scheduleSaveFailed', { message: error.message })); return null; }
    currentScheduleId = data.id;
    return currentScheduleId;
  }

  async function addToSchedule(kind, label, payload) {
    const scheduleId = await ensureScheduleId();
    if (!scheduleId) return;
    const position = scheduleItems.length > 0 ? Math.max(...scheduleItems.map((i) => i.position)) + 1 : 0;
    const { data, error } = await supabase.from('projection_schedule_items')
      .insert({ schedule_id: scheduleId, position, kind, label, payload })
      .select('id, position, kind, label, payload')
      .single();
    if (error) { window.alert(t('projection.scheduleSaveFailed', { message: error.message })); return; }
    scheduleItems.push(data);
    renderScheduleList();
  }

  async function removeScheduleItem(id) {
    const { error } = await supabase.from('projection_schedule_items').delete().eq('id', id);
    if (error) { window.alert(t('projection.scheduleSaveFailed', { message: error.message })); return; }
    scheduleItems = scheduleItems.filter((i) => i.id !== id);
    renderScheduleList();
  }

  async function moveScheduleItem(id, direction) {
    const idx = scheduleItems.findIndex((i) => i.id === id);
    const swapIdx = idx + direction;
    if (idx === -1 || swapIdx < 0 || swapIdx >= scheduleItems.length) return;

    const a = scheduleItems[idx];
    const b = scheduleItems[swapIdx];
    const [aPos, bPos] = [a.position, b.position];

    const [{ error: err1 }, { error: err2 }] = await Promise.all([
      supabase.from('projection_schedule_items').update({ position: bPos }).eq('id', a.id),
      supabase.from('projection_schedule_items').update({ position: aPos }).eq('id', b.id),
    ]);
    if (err1 || err2) { window.alert(t('projection.scheduleSaveFailed', { message: (err1 || err2).message })); return; }

    a.position = bPos;
    b.position = aPos;
    scheduleItems.sort((x, y) => x.position - y.position);
    renderScheduleList();
  }

  const SCHEDULE_ICONS = { bible: '📖', song: '🎵' };

  function renderScheduleList() {
    if (scheduleItems.length === 0) {
      scheduleListEl.innerHTML = `<p class="text-sm text-slate-400">${t('projection.scheduleEmpty')}</p>`;
      return;
    }
    const liveIdx = scheduleItems.findIndex((i) => i.id === liveScheduleItemId);
    scheduleListEl.innerHTML = scheduleItems.map((item, idx) => `
      <div class="flex items-center gap-2 border rounded-lg px-3 py-2 ${idx === liveIdx ? 'border-emerald-400 bg-emerald-50' : 'border-slate-200'}" data-item-id="${item.id}">
        <button type="button" data-action="run-item" class="flex-1 text-left text-sm hover:text-indigo-700">
          ${SCHEDULE_ICONS[item.kind] || ''} ${escapeHtml(item.label)}
          ${idx === liveIdx ? `<span class="ml-2 text-xs font-semibold text-emerald-700">${t('projection.live')}</span>` : ''}
          ${idx === liveIdx + 1 ? `<span class="ml-2 text-xs font-semibold text-indigo-500">${t('projection.next')}</span>` : ''}
        </button>
        <button type="button" data-action="move-up" class="text-slate-400 hover:text-slate-700 disabled:opacity-30" ${idx === 0 ? 'disabled' : ''}>&uarr;</button>
        <button type="button" data-action="move-down" class="text-slate-400 hover:text-slate-700 disabled:opacity-30" ${idx === scheduleItems.length - 1 ? 'disabled' : ''}>&darr;</button>
        <button type="button" data-action="remove-item" class="text-rose-400 hover:text-rose-600">&times;</button>
      </div>
    `).join('');

    scheduleListEl.querySelectorAll('[data-item-id]').forEach((row) => {
      const id = row.dataset.itemId;
      const item = scheduleItems.find((i) => i.id === id);
      row.querySelector('[data-action="run-item"]').addEventListener('click', () => runScheduleItem(item));
      row.querySelector('[data-action="move-up"]').addEventListener('click', () => moveScheduleItem(id, -1));
      row.querySelector('[data-action="move-down"]').addEventListener('click', () => moveScheduleItem(id, 1));
      row.querySelector('[data-action="remove-item"]').addEventListener('click', () => removeScheduleItem(id));
    });
  }

  async function runScheduleItem(item) {
    if (item.kind === 'bible') {
      setMode('bible');
      const p = item.payload;
      if (translationSelectEl.value !== p.translation || Number(bookSelectEl.value) !== p.bookNumber) {
        translationSelectEl.value = p.translation;
        renderBookOptions();
        bookSelectEl.value = String(p.bookNumber);
        await loadBook();
      }
      const idx = bookVerses.findIndex((v) => v.chapter === p.chapter && v.verse === p.verse);
      if (idx !== -1) projectVerseAt(idx);
    } else if (item.kind === 'song') {
      setMode('song');
      await selectSong(item.payload.songId, item.label);
      if (songSlides.length > 0) projectSlideAt(0);
    }

    // send() (called above, synchronously, however we got here)
    // always clears this first — re-mark it live now that we know the
    // schedule item actually is what went out, so the list can show
    // LIVE/NEXT badges.
    liveScheduleItemId = item.id;
    renderScheduleList();
    saveState(); // send() already saved once, but with liveScheduleItemId still null at that point
  }

  scheduleVerseBtn.addEventListener('click', async () => {
    const chapter = Number(chapterSelectEl.value);
    const verse = Number(verseSelectEl.value);
    if (!chapter || !verse) return;
    const bookLabel = bookSelectEl.options[bookSelectEl.selectedIndex]?.textContent || '';
    await addToSchedule('bible', `${bookLabel} ${chapter}:${verse}`, {
      translation: translationSelectEl.value,
      bookNumber: Number(bookSelectEl.value),
      chapter,
      verse,
    });
  });

  scheduleSongBtn.addEventListener('click', async () => {
    if (!selectedSongId) return;
    await addToSchedule('song', songTitle, { songId: selectedSongId });
  });

  // Restore the panel's own view of reality after a reload/re-mount --
  // see PROJECTION_STATE_KEY's header comment. The projector window
  // itself needs nothing here; this never broadcasts.
  const savedState = readProjectionState();
  if (savedState?.mode) setMode(savedState.mode);
  if (savedState?.fontScale) {
    currentFontScale = savedState.fontScale;
    fontScaleEl.value = String(Math.round(savedState.fontScale * 100));
    fontScaleValueEl.textContent = `${fontScaleEl.value}%`;
  }
  const restoreLive = savedState?.live;
  lastLiveDescriptor = restoreLive || null;

  loadBooks().then(async () => {
    if (restoreLive?.kind !== 'bible') { await loadBook(); return; }
    translationSelectEl.value = restoreLive.translation;
    renderBookOptions();
    bookSelectEl.value = String(restoreLive.bookNumber);
    await loadBook();
    const idx = bookVerses.findIndex((v) => v.chapter === restoreLive.chapter && v.verse === restoreLive.verse);
    if (idx === -1) return;
    verseIndex = idx;
    chapterSelectEl.value = String(restoreLive.chapter);
    renderVerseOptions();
    verseSelectEl.value = String(restoreLive.verse);
    prevVerseBtn.disabled = idx === 0;
    nextVerseBtn.disabled = idx === bookVerses.length - 1;
    const bookLabel = bookSelectEl.options[bookSelectEl.selectedIndex]?.textContent || '';
    restoreNowShowing({ kind: 'bible', reference: `${bookLabel} ${restoreLive.chapter}:${restoreLive.verse}`, lines: [bookVerses[idx].text], fontScale: currentFontScale });
  });

  loadSongList().then(async () => {
    if (restoreLive?.kind !== 'song') return;
    await selectSong(restoreLive.songId, restoreLive.songTitle);
    const idx = restoreLive.slideIndex;
    if (idx < 0 || idx >= songSlides.length) return;
    slideIndex = idx;
    renderSlideGrid();
    prevSlideBtn.disabled = idx === 0;
    nextSlideBtn.disabled = idx === songSlides.length - 1;
    slidePositionEl.textContent = t('projection.slideOf', { current: idx + 1, total: songSlides.length });
    restoreNowShowing({ kind: 'song', reference: songTitle, lines: songSlides[idx], fontScale: currentFontScale });
  });

  // A countdown is just text + an absolute timestamp -- fully
  // restorable, no Blob involved -- so unlike Image/Video/Presentation
  // below, re-show it in "Now Showing" (not re-broadcast: the
  // projector window already independently ticks its own copy from
  // the same endsAt, see projectorPage.js's showCountdown()).
  if (restoreLive?.kind === 'countdown' && new Date(restoreLive.endsAt).getTime() > Date.now()) {
    restoreNowShowing({ kind: 'countdown', text: restoreLive.text, endsAt: restoreLive.endsAt });
  }

  // A local image/video/presentation Blob only ever lived in the
  // previous mount's JS heap -- there's nothing to read back after a
  // reload. Say so, rather than silently showing "nothing live" while
  // something might still actually be on the real screen.
  if (restoreLive?.kind === 'image' || restoreLive?.kind === 'video' || restoreLive?.kind === 'presentation') {
    nowShowingEl.innerHTML = `<p class="text-amber-300 text-sm">${t('projection.localMediaLostOnReload')}</p>`;
  }

  liveScheduleItemId = savedState?.liveScheduleItemId ?? null;
  loadSchedule(scheduleDateEl.value);

  return {
    destroy() {
      document.removeEventListener('keydown', onKey);
      clearInterval(screenStatusTimer);
      clearInterval(monitorTimer);
      channel.close();
      voiceDetector?.stop();
      document.removeEventListener('click', closeSuggestionsOnOutsideClick);
      if (pendingImageObjectUrl) URL.revokeObjectURL(pendingImageObjectUrl);
      if (currentBackdropObjectUrl) URL.revokeObjectURL(currentBackdropObjectUrl);
      imageThumbnailUrls.forEach((url) => URL.revokeObjectURL(url));
      videoThumbnailUrls.forEach((url) => URL.revokeObjectURL(url));
      songCreatorModal.root.remove(); // appended to document.body, independent of `container`
      themeModal.root.remove();
    },
    // "Live" for the leave-guard means either actual content is on
    // screen, or the projector window itself is still open — an
    // operator who's set a background and gone fullscreen but hasn't
    // clicked Project on anything yet still considers that "a
    // projection" and shouldn't get silently switched away from it.
    isLive() {
      return !!(currentPayload && currentPayload.kind !== 'blank') || !!(projectorWindowRef && !projectorWindowRef.closed);
    },
  };
}

// One-off screen picker for the "Open Projector Screen" button --
// not reused elsewhere, so it's a plain function rather than a
// separate component module. Resolves once dismissed (chosen or
// cancelled), but repositioning the already-open projector window
// happens through onChoose, called synchronously from inside the
// picked button's own click handler.
// Shows immediately with a loading placeholder -- NOT gated on
// getScreenDetails() resolving first -- so this function's own
// returned promise can be awaited anywhere without ever delaying
// when the modal appears. Resolves a chosen screen object (with
// left/top/width/height), an empty object `{}` meaning "just open,
// no specific screen" (detection denied/failed after already
// showing the modal), or null if cancelled.
function pickScreen() {
  return new Promise((resolve) => {
    const root = document.createElement('div');
    root.className = 'fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4';
    root.innerHTML = `
      <div class="bg-white rounded-xl shadow-xl w-full max-w-sm p-6">
        <h2 class="text-lg font-bold mb-4">${t('projection.chooseScreen')}</h2>
        <div data-el="screen-options" class="space-y-2">
          <p class="text-sm text-slate-500">${t('common.loading')}</p>
        </div>
      </div>
    `;
    document.body.appendChild(root);
    const optionsEl = root.querySelector('[data-el="screen-options"]');

    function finish(result) {
      document.body.removeChild(root);
      resolve(result);
    }

    root.addEventListener('click', (e) => { if (e.target === root) finish(null); });

    window.getScreenDetails()
      .then((screenDetails) => {
        optionsEl.innerHTML = screenDetails.screens.map((s, i) => `
          <button type="button" data-screen-idx="${i}" class="block w-full text-left px-4 py-3 rounded-lg border border-slate-200 hover:bg-slate-50">
            ${escapeHtml(s.label || t('projection.screenN', { n: i + 1, width: s.width, height: s.height }))}${s.isPrimary ? ` — ${t('projection.thisScreen')}` : ''}
          </button>
        `).join('');
        optionsEl.querySelectorAll('[data-screen-idx]').forEach((btn) => {
          btn.addEventListener('click', () => finish(screenDetails.screens[Number(btn.dataset.screenIdx)]));
        });
      })
      .catch(() => {
        // Permission denied, or detection failed for some other
        // reason -- nothing to choose from, but still let the click
        // that opens/switches the window happen right here, fresh.
        optionsEl.innerHTML = `
          <button type="button" data-el="open-anyway" class="block w-full text-left px-4 py-3 rounded-lg border border-slate-200 hover:bg-slate-50">
            ${t('projection.thisScreen')}
          </button>
        `;
        optionsEl.querySelector('[data-el="open-anyway"]').addEventListener('click', () => finish({}));
      });
  });
}

function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
}

function escapeAttr(str) {
  return escapeHtml(str).replace(/"/g, '&quot;');
}
