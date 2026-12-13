// Church website pages editor (saas sql/182), opened from the church
// settings (tenantLogoModal.js -> "Public page" -> Website pages). The
// church's Super Admin writes pages (About us, Youth, Missions, ...)
// that appear on the church's public site (welcome.js): in its menu, as
// "Discover" cards on the Home page, and at
// www.churchonpoint.com/<church>/<page>.
//
// Each page: a title, an address (made from the title), an optional
// cover photo, formatted text (js/utils/richText.js -- the same renderer
// the public page uses, so Preview is exactly what visitors see), and
// Published / Draft. Photos are resized here and stored in the public
// tenant-logos bucket under <tenant_id>/site/ (only this church's Super
// Admin may write there). RLS on church_site_pages does the rest.
import { t } from '../i18n.js';
import { confirmDialog } from './confirmDialog.js';
import { renderRichText } from '../utils/richText.js';

const BUCKET = 'tenant-logos';
const PHOTO_MAX_PX = 1600;

function esc(s) {
  const d = document.createElement('div');
  d.textContent = s == null ? '' : String(s);
  return d.innerHTML;
}
const attr = (s) => esc(s).replace(/"/g, '&quot;');

export function slugify(title) {
  return String(title || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50).replace(/-+$/g, '');
}

// The public address of a church page: the short www.churchonpoint.com
// form on the live site, the welcome.html form anywhere else (local
// copies, previews), where the short form's redirect page isn't served.
export function publicPageUrl(churchSlug, pageSlug) {
  if (/(^|\.)churchonpoint\.com$/i.test(location.hostname)) {
    return `${location.origin}/${encodeURIComponent(churchSlug)}${pageSlug ? `/${encodeURIComponent(pageSlug)}` : ''}`;
  }
  return new URL(`welcome.html?church=${encodeURIComponent(churchSlug)}${pageSlug ? `&page=${encodeURIComponent(pageSlug)}` : ''}`, location.href).href;
}

export async function resizeToJpeg(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error(t('site.photoUnreadable')));
      el.src = url;
    });
    const scale = Math.min(1, PHOTO_MAX_PX / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85));
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function createChurchSitePagesModal({ supabase, tenantId, churchSlug }) {
  const root = document.createElement('div');
  root.className = 'fixed inset-0 z-50 hidden items-center justify-center bg-black/50 p-4';
  root.innerHTML = `
    <div class="bg-white rounded-xl shadow-xl w-full max-w-2xl max-h-[90vh] overflow-y-auto p-6" role="dialog" aria-modal="true" aria-labelledby="site-pages-title">
      <div class="flex items-center justify-between mb-1">
        <h2 id="site-pages-title" class="text-xl font-bold">${t('site.title')}</h2>
        <button type="button" data-action="close" aria-label="${attr(t('common.close'))}" class="text-slate-400 hover:text-slate-600 text-2xl leading-none w-11 h-11">&times;</button>
      </div>
      <p class="text-sm text-slate-500 mb-4">${t('site.intro')}</p>
      <div data-el="body"></div>
      <p data-el="status" class="text-sm mt-3" role="status"></p>
    </div>
  `;
  document.body.appendChild(root);

  const bodyEl = root.querySelector('[data-el="body"]');
  const statusEl = root.querySelector('[data-el="status"]');
  let pages = [];
  let editing = null; // { id?, title, slug, slugTouched, cover_url, body, published }
  let previewing = false;

  root.querySelectorAll('[data-action="close"]').forEach((b) => b.addEventListener('click', close));
  root.addEventListener('click', (e) => { if (e.target === root) close(); });

  function setStatus(text, tone = 'info') {
    statusEl.className = `text-sm mt-3 ${tone === 'error' ? 'text-rose-600' : tone === 'ok' ? 'text-emerald-600' : 'text-slate-500'}`;
    statusEl.textContent = text || '';
  }

  async function load() {
    bodyEl.innerHTML = `<p class="text-sm text-slate-500">${t('common.loading')}</p>`;
    const { data, error } = await supabase.from('church_site_pages')
      .select('id, slug, title, body, cover_url, sort_order, published, updated_at')
      .order('sort_order').order('title');
    if (error) { bodyEl.innerHTML = ''; setStatus(t('site.loadFailed', { message: error.message }), 'error'); return; }
    pages = data || [];
    renderList();
  }

  // ---------- list ----------
  function renderList() {
    editing = null;
    const homeUrl = publicPageUrl(churchSlug);
    bodyEl.innerHTML = `
      <div class="flex flex-wrap items-center justify-between gap-2 mb-3">
        <a href="${attr(homeUrl)}" target="_blank" rel="noopener" class="text-sm font-semibold text-indigo-700 underline break-all">${esc(homeUrl)}</a>
        <button type="button" data-action="add" class="h-11 px-4 rounded-lg bg-indigo-600 text-white text-sm font-medium hover:bg-indigo-700">${t('site.addPage')}</button>
      </div>
      ${pages.length === 0 ? `<p class="text-sm text-slate-500 border border-dashed border-slate-300 rounded-lg p-4">${t('site.empty')}</p>` : `
      <ul class="divide-y divide-slate-100 border border-slate-200 rounded-lg">
        ${pages.map((p, i) => `
          <li class="flex items-center gap-2 px-3 py-2">
            <div class="flex-1 min-w-0">
              <p class="font-semibold text-slate-800 truncate">${esc(p.title)}</p>
              <p class="text-xs ${p.published ? 'text-emerald-700' : 'text-slate-500'}">${p.published ? t('site.published') : t('site.draft')} · /${esc(p.slug)}</p>
            </div>
            <button type="button" data-move="${i}" data-dir="-1" ${i === 0 ? 'disabled' : ''} aria-label="${attr(t('site.moveUp'))}" class="w-11 h-11 rounded-lg text-slate-600 hover:bg-slate-100 disabled:opacity-30">↑</button>
            <button type="button" data-move="${i}" data-dir="1" ${i === pages.length - 1 ? 'disabled' : ''} aria-label="${attr(t('site.moveDown'))}" class="w-11 h-11 rounded-lg text-slate-600 hover:bg-slate-100 disabled:opacity-30">↓</button>
            ${p.published ? `<a href="${attr(publicPageUrl(churchSlug, p.slug))}" target="_blank" rel="noopener" class="h-11 px-3 rounded-lg text-sm text-indigo-700 hover:bg-indigo-50 flex items-center">${t('site.view')}</a>` : ''}
            <button type="button" data-edit="${i}" class="h-11 px-3 rounded-lg border border-slate-300 text-sm hover:bg-slate-50">${t('site.edit')}</button>
          </li>`).join('')}
      </ul>`}
    `;
    bodyEl.querySelector('[data-action="add"]').addEventListener('click', () => openEditor(null));
    bodyEl.querySelectorAll('[data-edit]').forEach((b) => b.addEventListener('click', () => openEditor(pages[Number(b.dataset.edit)])));
    bodyEl.querySelectorAll('[data-move]').forEach((b) => b.addEventListener('click', () => move(Number(b.dataset.move), Number(b.dataset.dir))));
  }

  async function move(index, dir) {
    const other = index + dir;
    if (other < 0 || other >= pages.length) return;
    const order = pages.map((p) => p.id);
    [order[index], order[other]] = [order[other], order[index]];
    setStatus(t('common.loading'));
    for (let i = 0; i < order.length; i += 1) {
      const page = pages.find((p) => p.id === order[i]);
      if (page.sort_order !== i * 10) {
        // eslint-disable-next-line no-await-in-loop
        const { error } = await supabase.from('church_site_pages').update({ sort_order: i * 10 }).eq('id', page.id);
        if (error) { setStatus(t('site.saveFailed', { message: error.message }), 'error'); return; }
      }
    }
    setStatus('');
    load();
  }

  // ---------- editor ----------
  function openEditor(page) {
    previewing = false;
    editing = page
      ? { id: page.id, title: page.title, slug: page.slug, slugTouched: true, cover_url: page.cover_url, body: page.body, published: page.published }
      : { title: '', slug: '', slugTouched: false, cover_url: null, body: '', published: true };
    setStatus('');
    renderEditor();
  }

  function renderEditor() {
    const e = editing;
    bodyEl.innerHTML = `
      <button type="button" data-action="back" class="text-sm font-semibold text-indigo-700 underline mb-3">← ${t('site.backToList')}</button>
      <label for="site-title" class="block text-sm font-medium text-slate-700 mb-1">${t('site.pageTitle')}</label>
      <input id="site-title" type="text" maxlength="80" data-el="title" value="${attr(e.title)}" placeholder="${attr(t('site.pageTitlePlaceholder'))}" class="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm mb-3" />

      <label for="site-slug" class="block text-sm font-medium text-slate-700 mb-1">${t('site.address')}</label>
      <input id="site-slug" type="text" maxlength="50" data-el="slug" value="${attr(e.slug)}" class="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm font-mono" />
      <p data-el="address" class="text-xs text-slate-500 mt-1 mb-3 break-all">${esc(publicPageUrl(churchSlug, e.slug || '…'))}</p>

      <p class="block text-sm font-medium text-slate-700 mb-1">${t('site.cover')}</p>
      <div class="flex items-center gap-3 mb-3">
        ${e.cover_url ? `<img src="${attr(e.cover_url)}" alt="" class="w-32 h-[72px] object-cover rounded-lg border border-slate-200">` : `<div class="w-32 h-[72px] rounded-lg bg-slate-100 border border-dashed border-slate-300"></div>`}
        <label class="h-11 px-3 rounded-lg border border-slate-300 text-sm flex items-center cursor-pointer hover:bg-slate-50">
          ${e.cover_url ? t('site.changeCover') : t('site.addCover')}
          <input type="file" accept="image/*" data-el="cover-file" class="sr-only" />
        </label>
        ${e.cover_url ? `<button type="button" data-action="remove-cover" class="h-11 px-3 rounded-lg text-sm text-rose-600 hover:bg-rose-50">${t('site.removeCover')}</button>` : ''}
      </div>

      <div class="flex items-center justify-between mb-1">
        <label for="site-body" class="text-sm font-medium text-slate-700">${t('site.text')}</label>
        <div class="flex rounded-lg border border-slate-300 overflow-hidden text-sm">
          <button type="button" data-action="write" class="h-9 px-3 ${previewing ? 'text-slate-600' : 'bg-slate-800 text-white'}">${t('site.write')}</button>
          <button type="button" data-action="preview" class="h-9 px-3 ${previewing ? 'bg-slate-800 text-white' : 'text-slate-600'}">${t('site.preview')}</button>
        </div>
      </div>
      <div data-el="toolbar" class="${previewing ? 'hidden' : 'flex'} flex-wrap gap-1 mb-1">
        <button type="button" data-insert="heading" class="h-9 px-2.5 rounded border border-slate-200 text-sm font-semibold hover:bg-slate-50" title="${attr(t('site.tbHeading'))}">${t('site.tbHeading')}</button>
        <button type="button" data-insert="bold" class="h-9 px-2.5 rounded border border-slate-200 text-sm font-bold hover:bg-slate-50">B</button>
        <button type="button" data-insert="italic" class="h-9 px-2.5 rounded border border-slate-200 text-sm italic hover:bg-slate-50">I</button>
        <button type="button" data-insert="list" class="h-9 px-2.5 rounded border border-slate-200 text-sm hover:bg-slate-50">${t('site.tbList')}</button>
        <button type="button" data-insert="link" class="h-9 px-2.5 rounded border border-slate-200 text-sm hover:bg-slate-50">${t('site.tbLink')}</button>
        <label class="h-9 px-2.5 rounded border border-slate-200 text-sm hover:bg-slate-50 flex items-center cursor-pointer">${t('site.tbPhoto')}<input type="file" accept="image/*" data-el="photo-file" class="sr-only" /></label>
      </div>
      ${previewing
        ? `<div class="border border-slate-200 rounded-lg p-4 bg-[#F6F4EF] flex flex-col gap-4 min-h-[260px]">${renderRichText(e.body) || `<p class="text-sm text-slate-400">${t('site.previewEmpty')}</p>`}</div>`
        : `<textarea id="site-body" data-el="text" rows="14" maxlength="30000" class="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm leading-relaxed" placeholder="${attr(t('site.textPlaceholder'))}">${esc(e.body)}</textarea>
           <p class="text-xs text-slate-500 mt-1">${t('site.formatHelp')}</p>`}

      <label class="flex items-center gap-2 mt-4 text-sm text-slate-700">
        <input type="checkbox" data-el="published" class="w-5 h-5" ${e.published ? 'checked' : ''} />
        ${t('site.publishLabel')}
      </label>

      <div class="flex flex-wrap items-center justify-between gap-2 mt-5">
        ${e.id ? `<button type="button" data-action="delete" class="h-11 px-4 rounded-lg text-rose-600 text-sm font-medium hover:bg-rose-50">${t('site.delete')}</button>` : '<span></span>'}
        <div class="flex gap-2">
          <button type="button" data-action="back" class="h-11 px-4 rounded-lg text-slate-600 text-sm hover:bg-slate-100">${t('common.cancel')}</button>
          <button type="button" data-action="save" class="h-11 px-5 rounded-lg bg-indigo-600 text-white text-sm font-medium hover:bg-indigo-700 disabled:opacity-50">${t('site.save')}</button>
        </div>
      </div>
    `;

    const titleEl = bodyEl.querySelector('[data-el="title"]');
    const slugEl = bodyEl.querySelector('[data-el="slug"]');
    const addressEl = bodyEl.querySelector('[data-el="address"]');
    const textEl = bodyEl.querySelector('[data-el="text"]');
    const showAddress = () => { addressEl.textContent = publicPageUrl(churchSlug, e.slug || '…'); };

    titleEl.addEventListener('input', () => {
      e.title = titleEl.value;
      if (!e.slugTouched) { e.slug = slugify(e.title); slugEl.value = e.slug; showAddress(); }
    });
    slugEl.addEventListener('input', () => { e.slugTouched = true; e.slug = slugEl.value; showAddress(); });
    slugEl.addEventListener('change', () => { e.slug = slugify(slugEl.value); slugEl.value = e.slug; showAddress(); });
    textEl?.addEventListener('input', () => { e.body = textEl.value; });
    // Remember the cursor: choosing a photo file moves the focus away.
    ['keyup', 'click', 'input', 'select'].forEach((ev) => textEl?.addEventListener(ev, () => { e.cursor = textEl.selectionStart; e.cursorEnd = textEl.selectionEnd; }));
    bodyEl.querySelector('[data-el="published"]').addEventListener('change', (ev) => { e.published = ev.target.checked; });

    bodyEl.querySelectorAll('[data-action="back"]').forEach((b) => b.addEventListener('click', backToList));
    bodyEl.querySelector('[data-action="write"]').addEventListener('click', () => { previewing = false; renderEditor(); });
    bodyEl.querySelector('[data-action="preview"]').addEventListener('click', () => { previewing = true; renderEditor(); });
    bodyEl.querySelector('[data-action="remove-cover"]')?.addEventListener('click', () => { e.cover_url = null; renderEditor(); });
    bodyEl.querySelector('[data-el="cover-file"]').addEventListener('change', async (ev) => {
      const url = await uploadPhoto(ev.target.files[0]);
      if (url) { e.cover_url = url; renderEditor(); }
    });
    bodyEl.querySelector('[data-el="photo-file"]')?.addEventListener('change', async (ev) => {
      const url = await uploadPhoto(ev.target.files[0]);
      if (url) insertAtCursor(textEl, `\n${url}\n`, '');
    });
    bodyEl.querySelectorAll('[data-insert]').forEach((b) => b.addEventListener('click', () => {
      const kind = b.dataset.insert;
      if (kind === 'heading') insertAtCursor(textEl, '\n## ', '');
      if (kind === 'bold') wrapSelection(textEl, '**', '**', t('site.sampleBold'));
      if (kind === 'italic') wrapSelection(textEl, '*', '*', t('site.sampleItalic'));
      if (kind === 'list') insertAtCursor(textEl, '\n- ', '');
      if (kind === 'link') wrapSelection(textEl, '[', '](https://)', t('site.sampleLink'));
    }));
    bodyEl.querySelector('[data-action="save"]').addEventListener('click', save);
    bodyEl.querySelector('[data-action="delete"]')?.addEventListener('click', remove);
  }

  // Where to insert: the live selection when the text box has the focus,
  // otherwise where the cursor last was (or the end of the text).
  function selectionOf(el) {
    if (document.activeElement === el) return [el.selectionStart, el.selectionEnd];
    const start = Math.min(editing.cursor ?? el.value.length, el.value.length);
    return [start, Math.min(Math.max(editing.cursorEnd ?? start, start), el.value.length)];
  }

  function insertAtCursor(el, before, after) {
    if (!el) return;
    const [start, end] = selectionOf(el);
    el.value = el.value.slice(0, start) + before + el.value.slice(start, end) + after + el.value.slice(end);
    const pos = start + before.length + (end - start);
    el.focus();
    el.setSelectionRange(pos, pos);
    editing.body = el.value;
    editing.cursor = pos;
    editing.cursorEnd = pos;
  }

  function wrapSelection(el, before, after, sample) {
    if (!el) return;
    const [start, end] = selectionOf(el);
    const chosen = el.value.slice(start, end) || sample;
    el.value = el.value.slice(0, start) + before + chosen + after + el.value.slice(end);
    el.focus();
    el.setSelectionRange(start + before.length, start + before.length + chosen.length);
    editing.body = el.value;
    editing.cursor = start + before.length;
    editing.cursorEnd = start + before.length + chosen.length;
  }

  async function uploadPhoto(file) {
    if (!file) return null;
    setStatus(t('site.uploading'));
    try {
      const blob = await resizeToJpeg(file);
      const id = (crypto.randomUUID && crypto.randomUUID()) || `${Date.now()}-${Math.random().toString(16).slice(2)}`;
      const path = `${tenantId}/site/${id}.jpg`;
      const { error } = await supabase.storage.from(BUCKET).upload(path, blob, { contentType: 'image/jpeg', upsert: false });
      if (error) throw error;
      const { data } = supabase.storage.from(BUCKET).getPublicUrl(path);
      setStatus('');
      return data.publicUrl;
    } catch (err) {
      setStatus(t('site.uploadFailed', { message: err.message || '' }), 'error');
      return null;
    }
  }

  async function backToList() {
    const original = editing?.id ? pages.find((p) => p.id === editing.id) : null;
    const changed = editing && (original
      ? (editing.title !== original.title || editing.slug !== original.slug || editing.body !== original.body
        || editing.cover_url !== original.cover_url || editing.published !== original.published)
      : (editing.title.trim() || editing.body.trim() || editing.cover_url));
    if (changed && !(await confirmDialog({ message: t('site.discardChanges'), confirmLabel: t('site.discard'), danger: true }))) return;
    setStatus('');
    renderList();
  }

  async function save() {
    const e = editing;
    const title = e.title.trim();
    const slug = slugify(e.slug || title);
    if (!title) { setStatus(t('site.needTitle'), 'error'); return; }
    if (!slug) { setStatus(t('site.needAddress'), 'error'); return; }
    const row = { title, slug, body: e.body, cover_url: e.cover_url, published: e.published };
    setStatus(t('common.loading'));
    const saveBtn = bodyEl.querySelector('[data-action="save"]');
    saveBtn.disabled = true;
    const { error } = e.id
      ? await supabase.from('church_site_pages').update(row).eq('id', e.id)
      : await supabase.from('church_site_pages').insert({ ...row, sort_order: (pages.length ? Math.max(...pages.map((p) => p.sort_order)) : 0) + 10 });
    saveBtn.disabled = false;
    if (error) {
      const message = error.code === '23505' ? t('site.addressTaken')
        : /too_many_pages/.test(error.message || '') ? t('site.tooManyPages')
        : t('site.saveFailed', { message: error.message });
      setStatus(message, 'error');
      return;
    }
    await load();
    setStatus(e.published ? t('site.savedPublished') : t('site.savedDraft'), 'ok');
  }

  async function remove() {
    if (!(await confirmDialog({ message: t('site.deleteConfirm', { title: editing.title }), confirmLabel: t('site.delete'), danger: true }))) return;
    const { error } = await supabase.from('church_site_pages').delete().eq('id', editing.id);
    if (error) { setStatus(t('site.saveFailed', { message: error.message }), 'error'); return; }
    await load();
    setStatus(t('site.deleted'), 'ok');
  }

  function open() {
    root.classList.remove('hidden');
    root.classList.add('flex');
    setStatus('');
    load();
  }

  function close() {
    root.classList.add('hidden');
    root.classList.remove('flex');
  }

  return { open, root };
}
