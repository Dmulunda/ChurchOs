// "Replacements" for every ministry other than the Choir (sql/203): the
// person scheduled asks the whole ministry or one person to replace
// them; whoever accepts takes the place automatically (the swap and the
// alerts happen in the database: request_ministry_replacement(),
// claim_ministry_replacement(), answer_ministry_replacement()).
// Shown under "Your assignments" on Ushers/Welcoming/Cleaning/...
// shifts, Media & Tech, Ecodim and Preaching.
import { t, formatDate } from '../i18n.js';
import { confirmDialog } from './confirmDialog.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function renderMinistryReplacements(container, { supabase, userId, departmentId }) {
  if (!container || !supabase || !userId || !departmentId) return;
  container.innerHTML = `
    <div class="bg-white rounded-xl shadow p-4 sm:p-6 mb-6">
      <h2 class="text-lg font-semibold mb-1">🔁 ${esc(t('ministryReplacement.title'))}</h2>
      <p class="text-sm text-slate-500 mb-4">${esc(t('ministryReplacement.intro'))}</p>
      <div data-el="coverable-section" class="mb-5 hidden">
        <div class="text-xs font-semibold uppercase tracking-wide text-amber-700 mb-2">${esc(t('ministryReplacement.canCover'))}</div>
        <div data-el="coverable" class="space-y-2"></div>
      </div>
      <div class="text-xs font-semibold uppercase tracking-wide text-slate-400 mb-2">${esc(t('ministryReplacement.mine'))}</div>
      <div data-el="mine" class="space-y-2"><p class="text-sm text-slate-500">${esc(t('common.loading'))}</p></div>
      <p data-el="msg" class="text-sm mt-3"></p>
    </div>`;
  const mineEl = container.querySelector('[data-el="mine"]');
  const coverEl = container.querySelector('[data-el="coverable"]');
  const coverSection = container.querySelector('[data-el="coverable-section"]');
  const msgEl = container.querySelector('[data-el="msg"]');
  let candidates = null;

  const say = (text, ok = true) => { msgEl.className = `text-sm mt-3 ${ok ? 'text-emerald-700' : 'text-rose-600'}`; msgEl.textContent = text; };

  load();

  async function load() {
    const [mine, open] = await Promise.all([
      supabase.rpc('my_ministry_assignments', { p_department_id: departmentId }),
      supabase.from('ministry_replacement_requests')
        .select('id, kind, label, service_date, note, target_id, requested_by, requester:profiles!requested_by ( full_name )')
        .eq('department_id', departmentId).eq('status', 'open').neq('requested_by', userId)
        .gte('service_date', new Date().toISOString().slice(0, 10))
        .order('service_date'),
    ]);
    if (mine.error) {
      // Database not updated yet (sql/203): hide the whole box.
      container.innerHTML = '';
      return;
    }
    renderMine(mine.data || []);
    renderCoverable((open.data || []).filter((r) => !r.target_id || r.target_id === userId));
  }

  function renderMine(rows) {
    if (rows.length === 0) {
      mineEl.innerHTML = `<p class="text-sm text-slate-500">${esc(t('ministryReplacement.noneUpcoming'))}</p>`;
      return;
    }
    mineEl.innerHTML = '';
    rows.forEach((row) => {
      const card = document.createElement('div');
      card.className = 'border border-slate-200 rounded-lg p-3';
      card.innerHTML = `
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="min-w-0">
            <div class="font-medium text-slate-800">${esc(row.label)}</div>
            <div class="text-sm text-slate-500">${esc(formatDate(row.service_date))}</div>
          </div>
          ${row.open_request_id
            ? `<div class="flex items-center gap-2"><span class="text-xs font-semibold rounded-full px-2 py-1 bg-amber-100 text-amber-800">⏳ ${esc(t('ministryReplacement.waiting'))}</span>
                 <button type="button" data-action="cancel" class="text-sm font-medium text-slate-500 hover:text-rose-600">${esc(t('ministryReplacement.cancel'))}</button></div>`
            : `<button type="button" data-action="ask" class="px-3 py-1.5 rounded-lg bg-indigo-600 text-white text-sm font-medium hover:bg-indigo-700">${esc(t('ministryReplacement.request'))}</button>`}
        </div>
        <div data-el="form"></div>`;
      card.querySelector('[data-action="ask"]')?.addEventListener('click', () => openForm(card.querySelector('[data-el="form"]'), row));
      card.querySelector('[data-action="cancel"]')?.addEventListener('click', async () => {
        const { error } = await supabase.rpc('answer_ministry_replacement', { p_id: row.open_request_id, p_action: 'cancel' });
        if (error) { say(error.message, false); return; }
        say(t('ministryReplacement.cancelled'));
        load();
      });
      mineEl.appendChild(card);
    });
  }

  async function openForm(formEl, row) {
    if (formEl.childElementCount) { formEl.innerHTML = ''; return; }
    if (!candidates) {
      const { data } = await supabase.rpc('ministry_replacement_candidates', { p_department_id: departmentId });
      candidates = data || [];
    }
    formEl.innerHTML = `
      <div class="mt-3 pt-3 border-t border-slate-100 space-y-2">
        <label class="block text-xs font-medium text-slate-500">${esc(t('ministryReplacement.who'))}</label>
        <select data-el="target" class="w-full border border-slate-300 rounded-lg px-2 py-1.5 text-sm">
          <option value="">${esc(t('ministryReplacement.anyone'))}</option>
          ${candidates.map((c) => `<option value="${c.id}">${esc(c.full_name || '—')}</option>`).join('')}
        </select>
        <input data-el="note" maxlength="500" placeholder="${esc(t('ministryReplacement.notePlaceholder'))}" class="w-full border border-slate-300 rounded-lg px-2 py-1.5 text-sm" />
        <button type="button" data-action="send" class="px-3 py-1.5 rounded-lg bg-indigo-600 text-white text-sm font-medium hover:bg-indigo-700">${esc(t('ministryReplacement.send'))}</button>
      </div>`;
    formEl.querySelector('[data-action="send"]').addEventListener('click', async (e) => {
      e.target.disabled = true;
      const { error } = await supabase.rpc('request_ministry_replacement', {
        p_kind: row.kind, p_assignment_id: row.assignment_id,
        p_target: formEl.querySelector('[data-el="target"]').value || null,
        p_note: formEl.querySelector('[data-el="note"]').value.trim() || null,
      });
      if (error) { e.target.disabled = false; say(error.message, false); return; }
      say(t('ministryReplacement.sent'));
      load();
    });
  }

  function renderCoverable(rows) {
    coverSection.classList.toggle('hidden', rows.length === 0);
    coverEl.innerHTML = '';
    rows.forEach((r) => {
      const card = document.createElement('div');
      card.className = 'border border-amber-200 bg-amber-50 rounded-lg p-3';
      card.innerHTML = `
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="min-w-0">
            <div class="font-medium text-slate-800">${esc(t('ministryReplacement.needs', { name: r.requester?.full_name || '—' }))}</div>
            <div class="text-sm text-slate-600">${esc(r.label)} · ${esc(formatDate(r.service_date))}</div>
            ${r.note ? `<div class="text-xs text-slate-500 mt-0.5">“${esc(r.note)}”</div>` : ''}
            ${r.target_id === userId ? `<div class="text-xs font-semibold text-indigo-700 mt-0.5">${esc(t('ministryReplacement.askedYou'))}</div>` : ''}
          </div>
          <div class="flex gap-2">
            <button type="button" data-action="claim" class="px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-sm font-medium hover:bg-emerald-700">${esc(t('ministryReplacement.claim'))}</button>
            ${r.target_id === userId ? `<button type="button" data-action="refuse" class="px-3 py-1.5 rounded-lg bg-slate-100 text-slate-700 text-sm font-medium hover:bg-rose-100">${esc(t('ministryReplacement.refuse'))}</button>` : ''}
          </div>
        </div>`;
      card.querySelector('[data-action="claim"]').addEventListener('click', async () => {
        const ok = await confirmDialog({ message: t('ministryReplacement.confirmClaim', { what: `${r.label} · ${formatDate(r.service_date)}` }), confirmLabel: t('ministryReplacement.claim'), danger: false });
        if (!ok) return;
        const { error } = await supabase.rpc('claim_ministry_replacement', { p_id: r.id });
        if (error) { say(error.message, false); load(); return; }
        say(t('ministryReplacement.claimed'));
        load();
      });
      card.querySelector('[data-action="refuse"]')?.addEventListener('click', async () => {
        const { error } = await supabase.rpc('answer_ministry_replacement', { p_id: r.id, p_action: 'refuse' });
        if (error) { say(error.message, false); return; }
        load();
      });
      coverEl.appendChild(card);
    });
  }
}
