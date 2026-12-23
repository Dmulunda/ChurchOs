// Cleaning's Supplies tab (sql/saas_platform/84) -- so volunteers can
// see what a task needs before they arrive, and leaders see what's
// running low. Grouped by an optional free-text task_label (e.g.
// "Bathroom", "Sanctuary") rather than tied to a specific scheduling
// row, keeping this simple. Only Cleaning gets this tab at all (see
// applyActiveDepartment() in app.js).
// sql/199: each article can have a photo (taken with the phone camera)
// and a condition, set when adding it or with Edit.
import { getEffectiveSupabase, getActiveDepartment } from '../departments.js';
import { t } from '../i18n.js';
import { confirmDialog } from './confirmDialog.js';
import { uploadPhoto, photoUrl, removePhoto, photoFieldHtml, wirePhotoField, openPhoto, hasColumn } from '../utils/photoUpload.js';

export const SUPPLY_CONDITIONS = ['new', 'good', 'worn', 'damaged', 'expired'];
const CONDITION_CLASSES = {
  new: 'bg-emerald-50 text-emerald-700',
  good: 'bg-sky-50 text-sky-700',
  worn: 'bg-amber-50 text-amber-700',
  damaged: 'bg-rose-50 text-rose-700',
  expired: 'bg-rose-50 text-rose-700',
};

export async function renderDepartmentSuppliesTab() {
  const supabase = getEffectiveSupabase();
  const active = getActiveDepartment();
  const container = document.querySelector('#dept-supplies-content');
  container.innerHTML = `<p class="text-slate-500">${t('common.loading')}</p>`;
  if (!active) return;

  const canManage = active.role === 'admin' || active.role === 'super_admin';
  const { data: { user } } = await supabase.auth.getUser();

  const [{ data: supplies, error }, withPhotos] = await Promise.all([
    supabase
      .from('department_supplies')
      .select('*')
      .eq('department_id', active.id)
      .order('task_label', { ascending: true, nullsFirst: false })
      .order('name', { ascending: true }),
    hasColumn(supabase, 'department_supplies', 'photo_path'),
  ]);

  if (error) {
    container.innerHTML = `<p class="text-rose-600">${t('supplies.loadFailed', { message: error.message })}</p>`;
    return;
  }

  const groups = new Map();
  (supplies || []).forEach((s) => {
    const key = s.task_label || t('supplies.ungrouped');
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(s);
  });

  container.innerHTML = `
    ${canManage ? `<button type="button" data-action="add-supply" class="mb-4 px-4 py-2 rounded-lg bg-indigo-600 text-white text-sm font-medium hover:bg-indigo-700">${t('supplies.add')}</button>` : ''}
    <div data-el="form-slot"></div>
    <div data-el="groups" class="space-y-6"></div>
  `;

  const groupsEl = container.querySelector('[data-el="groups"]');
  if (groups.size === 0) {
    groupsEl.innerHTML = `<p class="text-sm text-slate-400">${t('supplies.none')}</p>`;
  } else {
    groupsEl.innerHTML = Array.from(groups.entries()).map(([label, items]) => `
      <div>
        <h3 class="text-sm font-semibold text-slate-700 mb-2">${escapeHtml(label)}</h3>
        <div class="border border-slate-200 rounded-lg divide-y divide-slate-100">
          ${items.map((s) => renderRow(s, canManage, photoUrl(supabase, s.photo_path))).join('')}
        </div>
      </div>
    `).join('');
  }

  groupsEl.querySelectorAll('[data-supply-id]').forEach((row) => {
    const id = row.dataset.supplyId;
    const supply = (supplies || []).find((s) => s.id === id);
    row.querySelector('[data-action="decrement"]')?.addEventListener('click', () => adjustQuantity(supply, -1));
    row.querySelector('[data-action="increment"]')?.addEventListener('click', () => adjustQuantity(supply, 1));
    row.querySelector('[data-action="photo"]')?.addEventListener('click', () => openPhoto(photoUrl(supabase, supply.photo_path), supply.name));
    row.querySelector('[data-action="edit"]')?.addEventListener('click', () => openForm(supply));
    row.querySelector('[data-action="delete"]')?.addEventListener('click', async () => {
      const ok = await confirmDialog({ message: t('supplies.confirmDelete', { name: supply.name }), danger: true });
      if (!ok) return;
      await supabase.from('department_supplies').delete().eq('id', id);
      removePhoto(supabase, supply.photo_path);
      renderDepartmentSuppliesTab();
    });
  });

  async function adjustQuantity(supply, delta) {
    const next = Math.max(0, Number(supply.quantity_on_hand) + delta);
    await supabase.from('department_supplies').update({ quantity_on_hand: next, updated_by: user.id, updated_at: new Date().toISOString() }).eq('id', supply.id);
    renderDepartmentSuppliesTab();
  }

  container.querySelector('[data-action="add-supply"]')?.addEventListener('click', () => openForm(null));

  function openForm(supply) {
    const slot = container.querySelector('[data-el="form-slot"]');
    slot.innerHTML = `
      <div data-el="add-form" class="mb-4 border border-slate-200 rounded-lg p-4 bg-slate-50 space-y-2">
        <input type="text" data-el="name" placeholder="${t('supplies.namePlaceholder')}" value="${escapeHtml(supply?.name || '')}" class="w-full border border-slate-300 rounded-lg px-3 py-1.5 text-base sm:text-sm" />
        <input type="text" data-el="task-label" placeholder="${t('supplies.taskLabelPlaceholder')}" value="${escapeHtml(supply?.task_label || '')}" class="w-full border border-slate-300 rounded-lg px-3 py-1.5 text-base sm:text-sm" />
        <div class="flex gap-2">
          <label class="flex-1 text-xs text-slate-600">${t('supplies.quantityPlaceholder')}
            <input type="number" data-el="quantity" min="0" value="${supply ? escapeHtml(supply.quantity_on_hand) : ''}" class="mt-1 w-full border border-slate-300 rounded-lg px-3 py-1.5 text-base sm:text-sm" /></label>
          <label class="flex-1 text-xs text-slate-600">${t('supplies.unitPlaceholder')}
            <input type="text" data-el="unit" value="${escapeHtml(supply?.unit || '')}" class="mt-1 w-full border border-slate-300 rounded-lg px-3 py-1.5 text-base sm:text-sm" /></label>
        </div>
        <label class="block text-xs text-slate-600">${t('supplies.thresholdPlaceholder')}
          <input type="number" data-el="threshold" min="0" value="${supply ? escapeHtml(supply.low_stock_threshold) : ''}" class="mt-1 w-full border border-slate-300 rounded-lg px-3 py-1.5 text-base sm:text-sm" /></label>
        ${withPhotos ? `
          <label class="block text-xs text-slate-600">${t('supplies.condition')}
            <select data-el="condition" class="mt-1 w-full border border-slate-300 rounded-lg px-3 py-1.5 text-sm">
              ${SUPPLY_CONDITIONS.map((c) => `<option value="${c}" ${(supply?.condition || 'good') === c ? 'selected' : ''}>${t(`supplies.condition.${c}`)}</option>`).join('')}
            </select></label>
          ${photoFieldHtml(t('supplies.photo'), photoUrl(supabase, supply?.photo_path))}` : ''}
        <p data-el="msg" class="text-sm text-rose-600"></p>
        <div class="flex gap-2">
          <button type="button" data-action="save" class="px-3 py-1.5 rounded-lg bg-indigo-600 text-white text-sm font-medium hover:bg-indigo-700">${t('supplies.save')}</button>
          <button type="button" data-action="cancel" class="px-3 py-1.5 rounded-lg bg-slate-100 text-slate-700 text-sm font-medium hover:bg-slate-200">${t('common.cancel')}</button>
        </div>
      </div>
    `;
    const formEl = slot.querySelector('[data-el="add-form"]');
    const getPhoto = withPhotos ? wirePhotoField(formEl) : () => null;
    formEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    formEl.querySelector('[data-action="cancel"]').addEventListener('click', () => { slot.innerHTML = ''; });
    formEl.querySelector('[data-action="save"]').addEventListener('click', async (e) => {
      const name = formEl.querySelector('[data-el="name"]').value.trim();
      if (!name) return;
      e.target.disabled = true;
      const msg = formEl.querySelector('[data-el="msg"]');
      const row = {
        name,
        task_label: formEl.querySelector('[data-el="task-label"]').value.trim() || null,
        quantity_on_hand: Number(formEl.querySelector('[data-el="quantity"]').value) || 0,
        unit: formEl.querySelector('[data-el="unit"]').value.trim() || null,
        low_stock_threshold: Number(formEl.querySelector('[data-el="threshold"]').value) || 0,
        updated_by: user.id,
        updated_at: new Date().toISOString(),
      };
      if (withPhotos) {
        row.condition = formEl.querySelector('[data-el="condition"]').value;
        const file = getPhoto();
        if (file) {
          try {
            row.photo_path = await uploadPhoto(supabase, file, `supplies/${active.id}`);
          } catch (err) {
            msg.textContent = t('supplies.photoFailed', { message: err.message });
            e.target.disabled = false;
            return;
          }
        }
      }
      const { error: err } = supply
        ? await supabase.from('department_supplies').update(row).eq('id', supply.id)
        : await supabase.from('department_supplies').insert({ ...row, department_id: active.id });
      if (err) { msg.textContent = err.message; e.target.disabled = false; return; }
      if (supply && row.photo_path && supply.photo_path) removePhoto(supabase, supply.photo_path);
      renderDepartmentSuppliesTab();
    });
  }
}

function renderRow(s, canManage, imgUrl) {
  const isLow = Number(s.quantity_on_hand) <= Number(s.low_stock_threshold);
  return `
    <div class="flex items-center justify-between gap-3 px-3 py-2" data-supply-id="${s.id}">
      ${imgUrl
        ? `<button type="button" data-action="photo" class="shrink-0"><img src="${imgUrl}" alt="" loading="lazy" class="w-11 h-11 object-cover rounded-lg border border-slate-200" /></button>`
        : ''}
      <div class="flex-1 min-w-0">
        <p class="text-sm font-medium text-slate-700">${escapeHtml(s.name)}</p>
        <p class="text-xs text-slate-400">${escapeHtml(s.unit || '')}${s.condition ? ` <span class="ml-1 px-1.5 py-0.5 rounded-full ${CONDITION_CLASSES[s.condition] || 'bg-slate-100 text-slate-600'}">${t(`supplies.condition.${s.condition}`)}</span>` : ''}</p>
      </div>
      <div class="flex items-center gap-2 flex-wrap justify-end">
        ${canManage ? `<button type="button" data-action="decrement" class="w-7 h-7 rounded bg-slate-100 text-slate-600 hover:bg-slate-200">−</button>` : ''}
        <span class="text-sm font-semibold ${isLow ? 'text-rose-600' : 'text-slate-700'} w-10 text-center">${s.quantity_on_hand}</span>
        ${canManage ? `<button type="button" data-action="increment" class="w-7 h-7 rounded bg-slate-100 text-slate-600 hover:bg-slate-200">+</button>` : ''}
        ${isLow ? `<span class="text-xs font-medium text-rose-600 bg-rose-50 px-2 py-0.5 rounded-full">${t('supplies.lowStock')}</span>` : ''}
        ${canManage ? `<button type="button" data-action="edit" class="text-xs text-slate-600 hover:text-slate-800 ml-1">${t('common.edit')}</button>` : ''}
        ${canManage ? `<button type="button" data-action="delete" class="text-xs text-rose-600 hover:text-rose-700 ml-1">${t('supplies.delete')}</button>` : ''}
      </div>
    </div>
  `;
}

function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str == null ? '' : String(str);
  return div.innerHTML;
}
