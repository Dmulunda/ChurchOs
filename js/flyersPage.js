// Flyers tab -- gallery of saved flyers, a template picker for new
// ones, and the actual editor (js/components/flyerEditor.js) shown
// inline once a template (or an existing flyer) is opened. Same
// unconditional nav placement and canManage gating shape as
// js/eventsPage.js (department admin of some department, or Super
// Admin, via can_manage_flyers() on the DB side -- this page's own
// show/hide of buttons is a convenience, not the real gate).
import { getEffectiveSupabase, getGlobalRole, getMyDepartments } from './departments.js';
import { getTenantId, getTenant } from './tenant.js';
import { renderFlyerEditor, loadFlyerDraft, clearFlyerDraft } from './components/flyerEditor.js';
import { FLYER_TEMPLATES, FLYER_SIZES } from './flyerTemplates.js';
import { confirmDialog } from './components/confirmDialog.js';
import { renderServiceFlyersPanel } from './components/serviceFlyers.js';
import { t } from './i18n.js';

// Set by eventsPage.js's own "Create Flyer" button right before it
// switches to this tab -- renderFlyersTab() checks this once, at the
// very end, and jumps straight into a prefilled editor instead of the
// usual list view when it's set. A plain module-level handoff rather
// than a prop, since tabs are independent, lazily-rendered modules
// with no shared parent component to pass this through.
let pendingEventPrefill = null;
export function openFlyerForEvent(prefill) {
  pendingEventPrefill = prefill;
}

export async function renderFlyersTab() {
  const supabase = getEffectiveSupabase();
  const container = document.querySelector('#flyers-content');
  container.innerHTML = `<p class="text-slate-500">${t('common.loading')}</p>`;

  const { data: { user } } = await supabase.auth.getUser();
  if (!user) {
    container.innerHTML = `<p class="text-slate-500">${t('scheduling.pleaseSignIn')}</p>`;
    return;
  }

  const isSuperAdmin = getGlobalRole() === 'super_admin';
  const { data: myAdminDepts } = await supabase.from('department_memberships').select('department_id').eq('user_id', user.id).eq('role', 'admin').eq('status', 'approved');
  const canManage = isSuperAdmin || (myAdminDepts || []).length > 0;
  // Downloading flyers is for the Media team only (Media & Tech admins and
  // Super Admin), like the Flyers page itself.
  const canDownload = isSuperAdmin || (getMyDepartments() || []).some((d) => d.key === 'media_tech' && ['admin', 'super_admin'].includes(d.role));
  const tenantId = getTenantId?.() || null; // undefined on Main (no tenant.js there)
  const logoUrl = getTenant?.()?.logo_url || null;

  container.innerHTML = `
    <div class="flex flex-wrap items-center justify-between gap-3 mb-4">
      <p class="text-sm text-slate-500 min-w-[12rem] flex-1">${t('flyers.intro')}</p>
      <div class="flex items-center gap-2 flex-wrap">
      ${canDownload ? `<button type="button" data-action="service-flyers" class="px-4 py-2 rounded-lg bg-white border border-emerald-300 text-emerald-700 text-sm font-medium hover:bg-emerald-50 whitespace-nowrap">📺 ${t('serviceFlyers.title')}</button>` : ''}
      ${'' /* "Create with AI" is Main only (no AI on SaaS) */}
      ${canManage ? `<button type="button" data-action="new-flyer" class="px-4 py-2 rounded-lg bg-indigo-600 text-white text-sm font-medium hover:bg-indigo-700 whitespace-nowrap">${t('flyers.newFlyer')}</button>` : ''}
      </div>
    </div>
    <div data-el="service-area" class="hidden mb-4"></div>
    <div data-el="draft-banner" class="hidden mb-4"></div>
    <div data-el="template-picker" class="hidden mb-4"></div>
    <div data-el="list-area"></div>
    <div data-el="editor-area"></div>
  `;

  const draftBannerEl = container.querySelector('[data-el="draft-banner"]');
  const templatePickerEl = container.querySelector('[data-el="template-picker"]');
  const listAreaEl = container.querySelector('[data-el="list-area"]');
  const editorAreaEl = container.querySelector('[data-el="editor-area"]');

  // A draft left behind by a reload (versionCheck.js's own auto-update
  // now holds off while the editor is open, but a plain F5 or the OS
  // killing a backgrounded tab on mobile still get here) -- offer to
  // pick the in-progress edit back up instead of silently discarding it.
  function renderDraftBanner(draft) {
    const ageMinutes = Math.max(1, Math.round((Date.now() - draft.savedAt) / 60000));
    draftBannerEl.classList.remove('hidden');
    draftBannerEl.innerHTML = `
      <div class="flex items-center justify-between gap-3 border border-amber-200 bg-amber-50 rounded-lg px-4 py-2.5 flex-wrap">
        <p class="text-sm text-amber-800">${t('flyers.draftFound', { minutes: ageMinutes })}</p>
        <div class="flex items-center gap-2 shrink-0">
          <button type="button" data-action="resume-draft" class="px-3 py-1.5 rounded-lg bg-amber-600 text-white text-xs font-medium hover:bg-amber-700">${t('flyers.draftResume')}</button>
          <button type="button" data-action="discard-draft" class="px-3 py-1.5 rounded-lg bg-white border border-amber-300 text-amber-700 text-xs font-medium hover:bg-amber-100">${t('flyers.draftDiscard')}</button>
        </div>
      </div>
    `;
    draftBannerEl.querySelector('[data-action="resume-draft"]').addEventListener('click', () => {
      draftBannerEl.classList.add('hidden');
      draftBannerEl.innerHTML = '';
      listAreaEl.classList.add('hidden');
      openEditor({ flyerId: draft.flyerId, resumeDraft: draft });
    });
    draftBannerEl.querySelector('[data-action="discard-draft"]').addEventListener('click', () => {
      clearFlyerDraft();
      draftBannerEl.classList.add('hidden');
      draftBannerEl.innerHTML = '';
    });
  }

  const serviceAreaEl = container.querySelector('[data-el="service-area"]');
  container.querySelector('[data-action="service-flyers"]')?.addEventListener('click', () => {
    editorAreaEl.innerHTML = '';
    templatePickerEl.classList.add('hidden');
    listAreaEl.classList.add('hidden');
    serviceAreaEl.classList.remove('hidden');
    renderServiceFlyersPanel(serviceAreaEl, {
      supabase,
      onClose: () => { serviceAreaEl.classList.add('hidden'); serviceAreaEl.innerHTML = ''; listAreaEl.classList.remove('hidden'); },
    });
  });

  container.querySelector('[data-action="ai-flyer"]')?.addEventListener('click', () => {
    openAiFlyerDialog({
      supabase,
      onDesign: ({ design, sources, size }) => {
        clearFlyerDraft();
        templatePickerEl.classList.add('hidden');
        listAreaEl.classList.add('hidden');
        openEditor({ aiDesign: { design, sources, size } });
      },
    });
  });

  container.querySelector('[data-action="new-flyer"]')?.addEventListener('click', () => {
    listAreaEl.classList.add('hidden');
    renderTemplatePicker();
  });

  function renderTemplatePicker() {
    templatePickerEl.classList.remove('hidden');
    templatePickerEl.innerHTML = `
      <div class="border border-slate-200 rounded-lg p-4 bg-slate-50">
        <div class="flex items-center justify-between mb-3">
          <p class="text-sm font-semibold text-slate-700">${t('flyers.pickTemplate')}</p>
          <button type="button" data-action="cancel-picker" class="text-xs text-slate-500 hover:text-slate-700">${t('common.cancel')}</button>
        </div>
        <label class="block text-xs font-medium text-slate-600 mb-1">${t('flyers.pickSize')}</label>
        <select data-el="size-select" class="border border-slate-300 rounded-lg px-2 py-1.5 text-sm mb-3">
          ${Object.entries(FLYER_SIZES).map(([key, s]) => `<option value="${key}">${t(s.labelKey)}</option>`).join('')}
        </select>
        <div class="grid grid-cols-2 sm:grid-cols-3 gap-3">
          ${FLYER_TEMPLATES.map((tpl) => `
            <button type="button" data-template-key="${tpl.key}" class="border border-slate-200 rounded-lg overflow-hidden hover:border-indigo-400 text-left">
              <div style="background:${tpl.background}; height: 90px;"></div>
              <p class="text-xs font-medium text-slate-700 px-2 py-1.5">${t(tpl.labelKey)}</p>
            </button>
          `).join('')}
        </div>
      </div>
    `;
    templatePickerEl.querySelector('[data-action="cancel-picker"]').addEventListener('click', () => {
      templatePickerEl.classList.add('hidden');
      listAreaEl.classList.remove('hidden');
    });
    templatePickerEl.querySelectorAll('[data-template-key]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const tpl = FLYER_TEMPLATES.find((x) => x.key === btn.dataset.templateKey);
        const sizeKey = templatePickerEl.querySelector('[data-el="size-select"]').value;
        templatePickerEl.classList.add('hidden');
        templatePickerEl.innerHTML = '';
        openEditor({ template: tpl, sizeKey, logoUrl: getTenant?.()?.logo_url || null });
      });
    });
  }

  function openEditor(opts) {
    editorAreaEl.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
    renderFlyerEditor(editorAreaEl, {
      supabase, tenantId, currentUserId: user.id, canManage, canDownload,
      logoUrl: null,
      ...opts,
      onBack: () => { editorAreaEl.innerHTML = ''; listAreaEl.classList.remove('hidden'); loadList(); },
      onSaved: () => { loadList(); },
    });
  }

  async function loadList() {
    listAreaEl.innerHTML = `<p class="text-sm text-slate-500">${t('common.loading')}</p>`;
    const { data: flyers, error } = await supabase.from('flyers').select('*').order('updated_at', { ascending: false });
    if (error) {
      listAreaEl.innerHTML = `<p class="text-sm text-rose-600">${t('flyers.loadFailed', { message: error.message })}</p>`;
      return;
    }
    if ((flyers || []).length === 0) {
      listAreaEl.innerHTML = `<p class="text-sm text-slate-400">${t('flyers.none')}</p>`;
      return;
    }
    listAreaEl.innerHTML = `<div class="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-4"></div>`;
    const gridEl = listAreaEl.querySelector('div');
    gridEl.innerHTML = flyers.map((f) => {
      const thumbUrl = f.thumbnail_path ? supabase.storage.from('flyers').getPublicUrl(f.thumbnail_path).data.publicUrl : null;
      return `
        <div class="border border-slate-200 rounded-lg overflow-hidden" data-flyer-id="${f.id}">
          <button type="button" data-action="open" class="block w-full aspect-square bg-slate-100 flex items-center justify-center overflow-hidden">
            ${thumbUrl ? `<img src="${escapeAttr(thumbUrl)}" alt="" class="w-full h-full object-contain" />` : `<span class="text-xs text-slate-400">${t('flyers.noPreview')}</span>`}
          </button>
          <div class="p-2">
            <p class="text-xs font-medium text-slate-700 truncate">${escapeHtml(f.title)}</p>
            <div class="flex items-center gap-2 mt-1 flex-wrap">
              ${canDownload ? `<button type="button" data-action="download" class="text-[11px] text-emerald-700 hover:text-emerald-800 font-medium">⬇ ${t('flyers.download')}</button>` : ''}
              ${canManage ? `<button type="button" data-action="duplicate" class="text-[11px] text-indigo-600 hover:text-indigo-700">${t('flyers.duplicate')}</button>` : ''}
              ${canManage ? `<button type="button" data-action="delete" class="text-[11px] text-rose-600 hover:text-rose-700">${t('flyers.delete')}</button>` : ''}
            </div>
          </div>
        </div>
      `;
    }).join('');

    gridEl.querySelectorAll('[data-flyer-id]').forEach((card) => {
      const id = card.dataset.flyerId;
      const flyer = flyers.find((f) => f.id === id);
      card.querySelector('[data-action="open"]').addEventListener('click', () => {
        listAreaEl.classList.add('hidden');
        openEditor({ flyerId: id });
      });
      card.querySelector('[data-action="download"]')?.addEventListener('click', (e) => {
        e.stopPropagation();
        listAreaEl.classList.add('hidden');
        openEditor({ flyerId: id, openDownload: true });
      });
      card.querySelector('[data-action="duplicate"]')?.addEventListener('click', async (e) => {
        e.stopPropagation();
        const newId = crypto.randomUUID();
        const payload = {
          id: newId,
          title: t('flyers.copyOf', { title: flyer.title }),
          category: flyer.category,
          canvas_json: flyer.canvas_json,
          canvas_width: flyer.canvas_width,
          canvas_height: flyer.canvas_height,
          thumbnail_path: flyer.thumbnail_path,
          event_id: null,
          created_by: user.id,
        };
        if (tenantId) payload.tenant_id = tenantId;
        await supabase.from('flyers').insert(payload);
        loadList();
      });
      card.querySelector('[data-action="delete"]')?.addEventListener('click', async (e) => {
        e.stopPropagation();
        const ok = await confirmDialog({ message: t('flyers.confirmDelete', { title: flyer.title }), danger: true });
        if (!ok) return;
        await supabase.from('flyers').delete().eq('id', id);
        loadList();
      });
    });
  }

  if (pendingEventPrefill) {
    // A fresh, explicit action always wins over a stale draft from a
    // previous, unrelated edit session.
    clearFlyerDraft();
    const prefill = pendingEventPrefill;
    pendingEventPrefill = null;
    const tpl = FLYER_TEMPLATES.find((x) => x.category === prefill.category) || FLYER_TEMPLATES[0];
    listAreaEl.classList.add('hidden');
    openEditor({ template: tpl, sizeKey: 'instagram_square', logoUrl: getTenant?.()?.logo_url || null, eventPrefill: prefill });
  } else {
    loadList();
    const draft = loadFlyerDraft();
    if (draft) renderDraftBanner(draft);
  }
}

// ---------- ✨ Create with AI ----------
// The person picks 2–3 flyers (photos from their phone/computer or flyers
// already saved here). They are shrunk in the browser and sent to the
// ai-flyer function, which returns a layout. The editor then builds it
// from ordinary objects, so every text, photo and the background can be
// changed afterwards.
const AI_MAX_SIDE = 1280;

function loadImageEl(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('image'));
    img.src = src;
  });
}

function shrinkToCanvas(img) {
  const scale = Math.min(1, AI_MAX_SIDE / Math.max(img.naturalWidth || img.width, img.naturalHeight || img.height));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round((img.naturalWidth || img.width) * scale));
  c.height = Math.max(1, Math.round((img.naturalHeight || img.height) * scale));
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(img, 0, 0, c.width, c.height);
  return c;
}

async function openAiFlyerDialog({ supabase, onDesign }) {
  const { data: saved } = await supabase.from('flyers').select('id, title, thumbnail_path').order('updated_at', { ascending: false }).limit(30);
  const savedList = (saved || []).filter((f) => f.thumbnail_path).map((f) => ({
    id: f.id, title: f.title, url: supabase.storage.from('flyers').getPublicUrl(f.thumbnail_path).data.publicUrl,
  }));
  const picked = []; // { key, label, canvas }
  const root = document.createElement('div');
  root.className = 'fixed inset-0 z-[80] flex items-end sm:items-center justify-center bg-black/50 p-0 sm:p-4';
  root.innerHTML = `
    <div class="bg-white w-full sm:max-w-xl rounded-t-2xl sm:rounded-2xl shadow-2xl max-h-[92vh] overflow-y-auto">
      <div class="flex items-center justify-between px-5 pt-4 pb-1">
        <h2 class="text-base font-bold text-slate-900">✨ ${escapeHtml(t('flyers.ai.title'))}</h2>
        <button type="button" data-close class="text-slate-400 hover:text-slate-600 text-2xl leading-none">&times;</button>
      </div>
      <p class="px-5 text-xs text-slate-500">${escapeHtml(t('flyers.ai.intro'))}</p>
      <div class="px-5 py-4 space-y-4">
        <div>
          <div class="flex items-center justify-between mb-1.5">
            <p class="text-xs font-semibold text-slate-500">${escapeHtml(t('flyers.ai.sources'))} <span data-count>0</span>/3</p>
            <label class="text-xs font-medium text-indigo-600 cursor-pointer">📎 ${escapeHtml(t('flyers.ai.upload'))}<input type="file" accept="image/*" multiple class="hidden" data-file /></label>
          </div>
          <div data-picked class="flex gap-2 flex-wrap min-h-[84px] rounded-xl border-2 border-dashed border-slate-200 p-2"></div>
        </div>
        ${savedList.length ? `<div>
          <p class="text-xs font-semibold text-slate-500 mb-1.5">${escapeHtml(t('flyers.ai.fromSaved'))}</p>
          <div class="flex gap-2 overflow-x-auto pb-1" data-saved>
            ${savedList.map((f) => `<button type="button" data-saved-id="${f.id}" title="${escapeAttr(f.title)}" class="shrink-0 w-20 h-20 rounded-lg overflow-hidden border border-slate-200 bg-slate-100"><img src="${escapeAttr(f.url)}" alt="" class="w-full h-full object-cover" /></button>`).join('')}
          </div>
        </div>` : ''}
        <div>
          <p class="text-xs font-semibold text-slate-500 mb-1.5">${escapeHtml(t('flyers.ai.instructions'))}</p>
          <textarea data-instr rows="3" maxlength="800" class="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm" placeholder="${escapeAttr(t('flyers.ai.instructionsPh'))}"></textarea>
        </div>
        <div>
          <p class="text-xs font-semibold text-slate-500 mb-1.5">${escapeHtml(t('flyers.pickSize'))}</p>
          <select data-size class="border border-slate-300 rounded-lg px-2 py-1.5 text-sm w-full">
            ${Object.entries(FLYER_SIZES).map(([key, sz]) => `<option value="${key}">${escapeHtml(t(sz.labelKey))} (${sz.width}×${sz.height})</option>`).join('')}
          </select>
        </div>
        <button type="button" data-go class="w-full py-2.5 rounded-xl bg-indigo-600 text-white font-semibold disabled:opacity-50">✨ ${escapeHtml(t('flyers.ai.create'))}</button>
        <p data-msg class="text-xs text-slate-500"></p>
      </div>
    </div>`;
  document.body.appendChild(root);
  const close = () => root.remove();
  root.querySelector('[data-close]').addEventListener('click', close);
  const msg = (text, bad) => { const el = root.querySelector('[data-msg]'); el.textContent = text || ''; el.className = `text-xs ${bad ? 'text-rose-600' : 'text-slate-500'}`; };

  function renderPicked() {
    root.querySelector('[data-count]').textContent = String(picked.length);
    const box = root.querySelector('[data-picked]');
    box.innerHTML = picked.length ? '' : `<p class="text-xs text-slate-400 m-auto">${escapeHtml(t('flyers.ai.empty'))}</p>`;
    picked.forEach((p, i) => {
      const w = document.createElement('div');
      w.className = 'relative w-20 h-20 rounded-lg overflow-hidden border border-slate-200 bg-slate-100';
      w.innerHTML = `<img src="${p.canvas.toDataURL('image/jpeg', 0.6)}" alt="" class="w-full h-full object-cover" /><button type="button" class="absolute top-0.5 right-0.5 w-5 h-5 rounded-full bg-black/60 text-white text-xs leading-none">&times;</button>`;
      w.querySelector('button').addEventListener('click', () => { picked.splice(i, 1); renderPicked(); });
      box.appendChild(w);
    });
  }
  renderPicked();

  async function addFromSrc(key, src) {
    if (picked.length >= 3) { msg(t('flyers.ai.max3'), true); return; }
    if (picked.some((p) => p.key === key)) return;
    try {
      const img = await loadImageEl(src);
      picked.push({ key, canvas: shrinkToCanvas(img) });
      msg('');
      renderPicked();
    } catch { msg(t('flyers.ai.imageFailed'), true); }
  }
  root.querySelector('[data-file]').addEventListener('change', async (e) => {
    for (const file of Array.from(e.target.files || [])) {
      const url = URL.createObjectURL(file);
      await addFromSrc(`file:${file.name}:${file.size}`, url);
      URL.revokeObjectURL(url);
    }
    e.target.value = '';
  });
  root.querySelectorAll('[data-saved-id]').forEach((b) => b.addEventListener('click', () => {
    const f = savedList.find((x) => x.id === b.dataset.savedId);
    if (f) addFromSrc(`saved:${f.id}`, f.url);
  }));

  root.querySelector('[data-go]').addEventListener('click', async (e) => {
    if (picked.length < 2) { msg(t('flyers.ai.need2'), true); return; }
    const sizeKey = root.querySelector('[data-size]').value;
    const sz = FLYER_SIZES[sizeKey];
    e.target.disabled = true;
    msg(t('flyers.ai.working'));
    try {
      const images = picked.map((p) => p.canvas.toDataURL('image/jpeg', 0.85).split(',')[1]);
      const { data, error } = await supabase.functions.invoke('ai-flyer', {
        body: { images, instructions: root.querySelector('[data-instr]').value.trim(), width: sz.width, height: sz.height },
      });
      if (error) {
        let detail = error.message;
        try { detail = (await error.context.json()).error || detail; } catch { /* keep */ }
        throw new Error(detail);
      }
      if (!data?.design) throw new Error(data?.error || t('flyers.ai.failed'));
      close();
      onDesign({ design: data.design, sources: picked.map((p) => p.canvas), size: { width: sz.width, height: sz.height } });
    } catch (err) {
      msg(t('flyers.ai.errorWith', { message: err.message || String(err) }), true);
      e.target.disabled = false;
    }
  });
}

function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str == null ? '' : String(str);
  return div.innerHTML;
}
function escapeAttr(str) {
  return escapeHtml(str).replaceAll('"', '&quot;');
}
