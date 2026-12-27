// Service flyers -- the flyers Media admins pick for a church service.
// Each one has a service date, a title, an optional note and an image
// (uploaded here, or saved from a flyer made in Flyers via the editor's
// Download dialog → "Add to a service"). The Projection tool lists the
// ones for today and the coming days (projectionControl.js).
// Table: service_flyers (sql/179). Images: public 'flyers' bucket,
// <church id>/service-flyers/<id>.jpg.
import { t } from '../i18n.js';
import { todayLocal } from '../utils/date.js';
import { confirmDialog } from './confirmDialog.js';
import { getTenantId } from '../tenant.js';

const BUCKET = 'flyers';
const MAX_SIDE = 2400;
const MAX_VIDEO_BYTES = 200 * 1024 * 1024; // the 'flyers' bucket's limit (sql 207)
const videoExt = (blob) => ((blob.name || '').match(/\.(mp4|m4v|webm|mov)$/i)?.[1]
  || ({ 'video/webm': 'webm', 'video/quicktime': 'mov', 'video/x-m4v': 'm4v' }[blob.type]) || 'mp4').toLowerCase();

export function nextServiceDate() {
  // Today if it is Sunday, otherwise the coming Sunday.
  const d = new Date();
  d.setDate(d.getDate() + ((7 - d.getDay()) % 7));
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function serviceFlyerUrl(supabase, path) {
  return supabase.storage.from(BUCKET).getPublicUrl(path).data.publicUrl;
}

async function shrinkImage(blob) {
  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error(t('serviceFlyers.badImage')));
      i.src = url;
    });
    const scale = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.round(img.naturalWidth * scale);
    c.height = Math.round(img.naturalHeight * scale);
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(img, 0, 0, c.width, c.height);
    return await new Promise((resolve) => c.toBlob(resolve, 'image/jpeg', 0.9));
  } finally {
    URL.revokeObjectURL(url);
  }
}

// Saves one service flyer. `blob` can be any image; it is turned into a
// JPEG of at most 2400 px on its longest side.
export async function addServiceFlyer(supabase, { blob, serviceDate, title, notes = null, sourceFlyerId = null }) {
  // A video is kept as it is (sql 207); an image becomes a JPEG.
  const isVideo = (blob.type || '').startsWith('video/');
  if (isVideo && blob.size > MAX_VIDEO_BYTES) throw new Error(t('serviceFlyers.videoTooBig'));
  const jpeg = isVideo ? blob : await shrinkImage(blob);
  if (!jpeg) throw new Error(t('serviceFlyers.badImage'));
  const id = crypto.randomUUID();
  // SaaS: each church's flyer images live under its own folder.
  const tenant = getTenantId?.();
  const path = `${tenant ? `${tenant}/` : ''}service-flyers/${id}.${isVideo ? videoExt(blob) : 'jpg'}`;
  const { error: upErr } = await supabase.storage.from(BUCKET).upload(path, jpeg, { contentType: isVideo ? (blob.type || 'video/mp4') : 'image/jpeg', upsert: false });
  if (upErr) throw upErr;
  const { error } = await supabase.from('service_flyers').insert({
    id, service_date: serviceDate, title: title.trim().slice(0, 120),
    notes: notes?.trim() ? notes.trim().slice(0, 500) : null,
    image_path: path, source_flyer_id: sourceFlyerId, media_type: isVideo ? 'video' : 'image',
  });
  if (error) {
    await supabase.storage.from(BUCKET).remove([path]).catch(() => {});
    throw error;
  }
  return id;
}

function formatDay(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
}

export async function renderServiceFlyersPanel(el, { supabase, onClose }) {
  let showPast = false;
  el.innerHTML = `
    <div class="rounded-xl border border-slate-200 bg-white">
      <div class="flex items-center justify-between gap-2 px-4 pt-4">
        <div>
          <h2 class="text-base font-bold text-slate-900">📺 ${escapeHtml(t('serviceFlyers.title'))}</h2>
          <p class="text-xs text-slate-500">${escapeHtml(t('serviceFlyers.intro'))}</p>
        </div>
        ${onClose ? `<button type="button" data-close class="text-sm text-slate-500 hover:text-slate-700 whitespace-nowrap">← ${escapeHtml(t('serviceFlyers.back'))}</button>` : ''}
      </div>
      <form data-form class="m-4 p-3 rounded-xl bg-slate-50 border border-slate-200 grid gap-3 sm:grid-cols-2">
        <label class="text-xs font-semibold text-slate-600">${escapeHtml(t('serviceFlyers.date'))}
          <input type="date" name="date" required class="mt-1 w-full border border-slate-300 rounded-lg px-2 py-1.5 text-sm font-normal" />
        </label>
        <label class="text-xs font-semibold text-slate-600">${escapeHtml(t('serviceFlyers.flyerTitle'))}
          <input type="text" name="title" required maxlength="120" placeholder="${escapeAttr(t('serviceFlyers.titlePh'))}" class="mt-1 w-full border border-slate-300 rounded-lg px-2 py-1.5 text-sm font-normal" />
        </label>
        <label class="text-xs font-semibold text-slate-600 sm:col-span-2">${escapeHtml(t('serviceFlyers.notes'))}
          <input type="text" name="notes" maxlength="500" placeholder="${escapeAttr(t('serviceFlyers.notesPh'))}" class="mt-1 w-full border border-slate-300 rounded-lg px-2 py-1.5 text-sm font-normal" />
        </label>
        <div class="sm:col-span-2 flex flex-wrap items-center gap-3">
          <label class="px-3 py-1.5 rounded-lg bg-white border border-slate-300 text-sm font-medium text-slate-700 cursor-pointer">🖼️ 🎬 ${escapeHtml(t('serviceFlyers.chooseImageOrVideo'))}
            <input type="file" name="image" accept="image/*,video/mp4,video/webm,video/quicktime,video/x-m4v" class="hidden" />
          </label>
          <img data-preview alt="" class="hidden h-16 rounded border border-slate-200" />
          <video data-preview-video muted playsinline class="hidden h-16 rounded border border-slate-200 bg-black"></video>
          <span data-file class="text-xs text-slate-500"></span>
        </div>
        <p class="sm:col-span-2 text-xs text-slate-500">💡 ${escapeHtml(t('serviceFlyers.fromFlyersHint'))}</p>
        <div class="sm:col-span-2 flex items-center gap-3">
          <button type="submit" class="px-4 py-2 rounded-lg bg-indigo-600 text-white text-sm font-semibold disabled:opacity-50">＋ ${escapeHtml(t('serviceFlyers.add'))}</button>
          <span data-msg class="text-xs"></span>
        </div>
      </form>
      <div class="px-4 pb-4">
        <label class="flex items-center gap-2 text-xs text-slate-500 mb-2"><input type="checkbox" data-past /> ${escapeHtml(t('serviceFlyers.showPast'))}</label>
        <div data-list></div>
      </div>
    </div>`;
  const form = el.querySelector('[data-form]');
  form.elements.date.value = nextServiceDate();
  el.querySelector('[data-close]')?.addEventListener('click', () => onClose?.());
  const msg = (text, bad) => { const m = el.querySelector('[data-msg]'); m.textContent = text || ''; m.className = `text-xs ${bad ? 'text-rose-600' : 'text-emerald-700'}`; };

  let pickedFile = null;
  form.elements.image.addEventListener('change', (e) => {
    pickedFile = e.target.files?.[0] || null;
    const prev = el.querySelector('[data-preview]');
    const prevVideo = el.querySelector('[data-preview-video]');
    prev.classList.add('hidden');
    prevVideo.classList.add('hidden');
    if (pickedFile) {
      const shown = (pickedFile.type || '').startsWith('video/') ? prevVideo : prev;
      shown.src = URL.createObjectURL(pickedFile);
      shown.classList.remove('hidden');
      el.querySelector('[data-file]').textContent = pickedFile.name;
      if (!form.elements.title.value.trim()) form.elements.title.value = pickedFile.name.replace(/\.[a-z0-9]+$/i, '').slice(0, 120);
    }
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!pickedFile) { msg(t('serviceFlyers.needImage'), true); return; }
    const btn = form.querySelector('button[type="submit"]');
    btn.disabled = true;
    msg(t('common.saving'));
    try {
      await addServiceFlyer(supabase, {
        blob: pickedFile, serviceDate: form.elements.date.value,
        title: form.elements.title.value, notes: form.elements.notes.value,
      });
      pickedFile = null;
      form.elements.image.value = '';
      form.elements.title.value = '';
      form.elements.notes.value = '';
      el.querySelector('[data-preview]').classList.add('hidden');
      el.querySelector('[data-preview-video]').classList.add('hidden');
      el.querySelector('[data-file]').textContent = '';
      msg(t('serviceFlyers.added'));
      loadList();
    } catch (err) {
      msg(t('serviceFlyers.saveFailed', { message: err.message || String(err) }), true);
    } finally {
      btn.disabled = false;
    }
  });
  el.querySelector('[data-past]').addEventListener('change', (e) => { showPast = e.target.checked; loadList(); });

  async function loadList() {
    const listEl = el.querySelector('[data-list]');
    let q = supabase.from('service_flyers').select('id, service_date, title, notes, image_path, media_type, sort_order, created_at')
      .order('service_date', { ascending: !showPast ? true : false }).order('sort_order').order('created_at');
    if (!showPast) q = q.gte('service_date', todayLocal());
    const { data, error } = await q.limit(200);
    if (error) { listEl.innerHTML = `<p class="text-sm text-rose-600">${escapeHtml(error.message)}</p>`; return; }
    if (!data?.length) { listEl.innerHTML = `<p class="text-sm text-slate-400">${escapeHtml(t('serviceFlyers.none'))}</p>`; return; }
    const groups = new Map();
    data.forEach((r) => { if (!groups.has(r.service_date)) groups.set(r.service_date, []); groups.get(r.service_date).push(r); });
    listEl.innerHTML = [...groups.entries()].map(([day, rows]) => `
      <div class="mb-4">
        <p class="text-sm font-semibold text-slate-700 mb-2 capitalize">${escapeHtml(formatDay(day))}</p>
        <div class="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
          ${rows.map((r) => `
            <div class="border border-slate-200 rounded-lg overflow-hidden" data-sf="${r.id}">
              ${r.media_type === 'video'
                ? `<video src="${escapeAttr(serviceFlyerUrl(supabase, r.image_path))}" controls muted playsinline preload="metadata" class="w-full aspect-square object-contain bg-black"></video>`
                : `<img src="${escapeAttr(serviceFlyerUrl(supabase, r.image_path))}" alt="" class="w-full aspect-square object-contain bg-slate-100" />`}
              <div class="p-2">
                <p class="text-xs font-medium text-slate-700 truncate">${r.media_type === 'video' ? '🎬 ' : ''}${escapeHtml(r.title)}</p>
                ${r.notes ? `<p class="text-[11px] text-slate-500 line-clamp-2">${escapeHtml(r.notes)}</p>` : ''}
                <div class="flex items-center gap-2 mt-1">
                  <input type="date" value="${r.service_date}" data-move class="text-[11px] border border-slate-200 rounded px-1 py-0.5" title="${escapeAttr(t('serviceFlyers.changeDate'))}" />
                  <button type="button" data-del class="text-[11px] text-rose-600 hover:text-rose-700">${escapeHtml(t('flyers.delete'))}</button>
                </div>
              </div>
            </div>`).join('')}
        </div>
      </div>`).join('');
    listEl.querySelectorAll('[data-sf]').forEach((card) => {
      const row = data.find((r) => r.id === card.dataset.sf);
      card.querySelector('[data-move]').addEventListener('change', async (e) => {
        if (!e.target.value) return;
        const { error: upErr } = await supabase.from('service_flyers').update({ service_date: e.target.value }).eq('id', row.id);
        if (upErr) msg(upErr.message, true); else loadList();
      });
      card.querySelector('[data-del]').addEventListener('click', async () => {
        if (!(await confirmDialog({ message: t('serviceFlyers.confirmDelete', { title: row.title }), danger: true }))) return;
        const { error: delErr } = await supabase.from('service_flyers').delete().eq('id', row.id);
        if (delErr) { msg(delErr.message, true); return; }
        await supabase.storage.from(BUCKET).remove([row.image_path]).catch(() => {});
        loadList();
      });
    });
  }
  loadList();
}

// Media & Tech department → "Service flyers" tab (app.js 'dept-service-flyers').
export async function renderServiceFlyersTab() {
  const { getEffectiveSupabase } = await import('../departments.js');
  const el = document.querySelector('#dept-service-flyers-content');
  if (!el) return;
  await renderServiceFlyersPanel(el, { supabase: getEffectiveSupabase() });
}

function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str == null ? '' : String(str);
  return div.innerHTML;
}
function escapeAttr(str) {
  return escapeHtml(str).replaceAll('"', '&quot;');
}
