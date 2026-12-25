// Prayer requests (sql/067, extended by sql/saas_platform/125 for the
// public prayer link). Two entry points sharing one table:
// createPrayerRequestModal is the member-facing self-service form
// (plus their own request history), opened from the sidebar "More"
// menu; createPrayerRequestQueueModal is the handlers' queue —
// Intercession's own admins/secretaries, plus the pastoral team —
// opened from Intercession's Dashboard and from Super Admin Home. It
// shows BOTH sources (source='member'/'public_link') in one merged
// list, no separate "public requests" view anywhere.
// mark_prayer_request_prayed() (the RPC) is the only way a request
// gets marked handled, so handled_by/handled_at are always the real
// actor and the real server time.
import { t, appLocale } from '../i18n.js';

const PASTORAL_TEAM_ROLES = ['super_admin', 'pastor_admin', 'church_secretary'];

export function createPrayerRequestModal({ supabase, currentUserId }) {
  const root = document.createElement('div');
  root.className = 'fixed inset-0 z-50 hidden items-center justify-center bg-black/50 p-4';
  root.innerHTML = `
    <div class="bg-white rounded-xl shadow-xl w-full max-w-md max-h-[85vh] overflow-y-auto p-6">
      <div class="flex items-center justify-between mb-2">
        <h2 class="text-xl font-bold">${t('prayerRequest.title')}</h2>
        <button type="button" data-action="close" class="text-slate-400 hover:text-slate-600 text-2xl leading-none">&times;</button>
      </div>
      <p class="text-xs text-slate-500 mb-4">${t('prayerRequest.intro')}</p>
      <form data-el="form" class="space-y-3">
        <div>
          <label class="block text-sm font-medium text-slate-600 mb-1">${t('prayerRequest.text')}</label>
          <textarea name="request_text" rows="4" required placeholder="${t('prayerRequest.textPlaceholder')}"
                     class="w-full border border-slate-300 rounded-lg px-3 py-2"></textarea>
        </div>
        <label class="flex items-center gap-2 text-sm text-slate-600">
          <input type="checkbox" name="anonymous" class="rounded border-slate-300">
          ${t('prayerRequest.anonymousLabel')}
        </label>
        <div class="flex items-center gap-3">
          <button type="submit" data-el="submit-btn"
                  class="px-4 py-2 rounded-lg bg-indigo-600 text-white font-medium hover:bg-indigo-700 disabled:opacity-50">
            ${t('prayerRequest.submit')}
          </button>
          <span data-el="form-status" class="text-sm text-slate-500"></span>
        </div>
      </form>
      <div class="mt-6 pt-4 border-t border-slate-200">
        <h3 class="text-sm font-semibold text-slate-600 mb-2">${t('prayerRequest.myRequests')}</h3>
        <div data-el="history" class="space-y-2"></div>
      </div>
    </div>
  `;
  document.body.appendChild(root);

  const form = root.querySelector('[data-el="form"]');
  const formStatusEl = root.querySelector('[data-el="form-status"]');
  const submitBtn = root.querySelector('[data-el="submit-btn"]');
  const historyEl = root.querySelector('[data-el="history"]');

  root.querySelectorAll('[data-action="close"]').forEach((btn) => btn.addEventListener('click', close));
  root.addEventListener('click', (e) => { if (e.target === root) close(); });
  form.addEventListener('submit', handleSubmit);

  function open() {
    form.reset();
    formStatusEl.textContent = '';
    root.classList.remove('hidden');
    root.classList.add('flex');
    loadHistory();
  }

  function close() {
    root.classList.add('hidden');
    root.classList.remove('flex');
  }

  async function handleSubmit(e) {
    e.preventDefault();
    const requestText = form.elements.request_text.value.trim();
    const isAnonymous = form.elements.anonymous.checked;

    if (!requestText) {
      formStatusEl.className = 'text-sm text-rose-600';
      formStatusEl.textContent = t('prayerRequest.missingText');
      return;
    }

    submitBtn.disabled = true;
    formStatusEl.className = 'text-sm text-slate-500';
    formStatusEl.textContent = t('common.saving');

    const { error } = await supabase.from('prayer_requests').insert({
      user_id: isAnonymous ? null : currentUserId,
      request_text: requestText,
    });

    submitBtn.disabled = false;
    if (error) {
      formStatusEl.className = 'text-sm text-rose-600';
      formStatusEl.textContent = t('prayerRequest.submitFailed', { message: error.message });
      return;
    }

    formStatusEl.className = 'text-sm text-emerald-600';
    formStatusEl.textContent = t('prayerRequest.submitted');
    form.reset();
    loadHistory();
  }

  async function loadHistory() {
    historyEl.innerHTML = `<p class="text-sm text-slate-500">${t('common.loading')}</p>`;

    const { data, error } = await supabase
      .from('prayer_requests')
      .select('id, request_text, status, created_at')
      .eq('user_id', currentUserId)
      .order('created_at', { ascending: false });

    if (error) {
      historyEl.innerHTML = `<p class="text-sm text-rose-600">${t('prayerRequest.loadFailed', { message: error.message })}</p>`;
      return;
    }

    if (!data || data.length === 0) {
      historyEl.innerHTML = `<p class="text-sm text-slate-500">${t('prayerRequest.noRequests')}</p>`;
      return;
    }

    historyEl.innerHTML = data.map((row) => `
      <div class="border border-slate-200 rounded-lg p-2.5 text-sm">
        <div class="flex items-center justify-between gap-2">
          <span class="text-slate-500">${escapeHtml(new Date(row.created_at).toLocaleDateString(appLocale()))}</span>
          ${statusBadge(row.status)}
        </div>
        <p class="text-slate-700 mt-1">${escapeHtml(row.request_text)}</p>
      </div>
    `).join('');
  }

  return { open, root };
}

// Mountable render function (the pastoral dashboard's own Prayer
// Requests tab mounts this directly) plus a thin modal wrapper around
// it, same split userManager.js's renderUserManager/
// createUserManagerModal already uses.
export function renderPrayerRequestQueue(container, { supabase }) {
  container.innerHTML = `
    <label class="flex items-center gap-1.5 text-sm text-slate-600 mb-3">
      <select data-el="source-filter" class="border border-slate-300 rounded-lg px-2 py-1 text-sm">
        <option value="all">${t('prayerRequest.filterAll')}</option>
        <option value="named">${t('prayerRequest.filterNamed')}</option>
        <option value="anonymous">${t('prayerRequest.filterAnonymous')}</option>
      </select>
    </label>
    <div data-el="list" class="space-y-2"></div>
  `;
  const listEl = container.querySelector('[data-el="list"]');
  const sourceFilterEl = container.querySelector('[data-el="source-filter"]');
  let rows = [];
  let handlers = [];
  // Every approved member of the Intercession department can be given a
  // (non-private) prayer request, not only the pastoral team.
  let intercessors = [];
  // Ministries a request can be given to as a whole (sql/206).
  let ministries = [];

  sourceFilterEl.addEventListener('change', renderList);
  load();

  async function load() {
    listEl.innerHTML = `<p class="text-sm text-slate-500">${t('common.loading')}</p>`;

    const [{ data, error }, { data: handlerRows }] = await Promise.all([
      supabase
        .from('prayer_requests')
        .select(`
          id, request_text, status, created_at, admin_note, source,
          is_anonymous, name, phone, email, wants_contact, is_private, assigned_to,
          requester:profiles!user_id ( full_name ),
          assignee:profiles!assigned_to ( full_name ),
          assignees:prayer_request_assignees ( user_id, via_department_id )
        `)
        .eq('status', 'pending')
        .order('created_at', { ascending: true }),
      supabase.from('profiles').select('id, full_name').in('global_role', PASTORAL_TEAM_ROLES),
    ]);

    if (error) {
      listEl.innerHTML = `<p class="text-sm text-rose-600">${t('prayerRequest.loadFailed', { message: error.message })}</p>`;
      return;
    }

    rows = data || [];
    handlers = handlerRows || [];
    intercessors = [];
    const { data: deptRows } = await supabase.from('departments').select('id, name').order('name');
    ministries = deptRows || [];
    const { data: dept } = await supabase.from('departments').select('id').eq('key', 'intercession').maybeSingle();
    if (dept) {
      const { data: members } = await supabase.from('department_memberships')
        .select('user_id, profiles!user_id ( full_name, removed_at )')
        .eq('department_id', dept.id).eq('status', 'approved');
      const pastoralIds = new Set(handlers.map((h) => h.id));
      intercessors = (members || [])
        .filter((m) => m.profiles && !m.profiles.removed_at && !pastoralIds.has(m.user_id))
        .map((m) => ({ id: m.user_id, full_name: m.profiles.full_name }))
        .sort((a, b) => (a.full_name || '').localeCompare(b.full_name || ''));
    }
    renderList();
  }

  function renderList() {
    const filter = sourceFilterEl.value;
    const filtered = rows.filter((row) => {
      if (filter === 'all') return true;
      const anonymous = row.source === 'public_link' ? row.is_anonymous : row.source === 'newcomer' ? false : !row.requester?.full_name;
      return filter === 'anonymous' ? anonymous : !anonymous;
    });

    if (filtered.length === 0) {
      listEl.innerHTML = `<p class="text-sm text-slate-500">${t('prayerRequest.noPending')}</p>`;
      return;
    }

    listEl.innerHTML = '';
    filtered.forEach((row) => listEl.appendChild(buildRow(row)));
  }

  function submitterName(row) {
    // From the newcomer check-in form (sql/202).
    if (row.source === 'newcomer') {
      return `${escapeHtml(row.name || '—')} <span class="text-[11px] font-semibold rounded px-1.5 py-0.5 bg-amber-100 text-amber-800">${escapeHtml(t('prayerRequest.newcomer'))}</span>${/URGENT/.test(row.admin_note || '') ? ` <span class="text-[11px] font-bold rounded px-1.5 py-0.5 bg-rose-100 text-rose-700">${/VERY/.test(row.admin_note) ? '🚨' : '🔴'} URGENT</span>` : ''}`;
    }
    if (row.source === 'public_link') {
      return row.is_anonymous
        ? `<span class="italic text-slate-400">${t('prayerRequest.anonymousSubmitter')}</span>`
        : escapeHtml(row.name || t('prayerRequest.anonymousSubmitter'));
    }
    return row.requester?.full_name
      ? escapeHtml(row.requester.full_name)
      : `<span class="italic text-slate-400">${t('prayerRequest.anonymousSubmitter')}</span>`;
  }

  function buildRow(row) {
    const all = row.assignees && row.assignees.length ? row.assignees : (row.assigned_to ? [{ user_id: row.assigned_to }] : []);
    // People picked one by one, and ministries given the request as a whole.
    const chosen = all.filter((a) => !a.via_department_id).map((a) => a.user_id);
    const viaDept = new Map();
    all.filter((a) => a.via_department_id).forEach((a) => viaDept.set(a.via_department_id, (viaDept.get(a.via_department_id) || 0) + 1));
    const deptName = (id) => ministries.find((d) => d.id === id)?.name || '—';
    const nameOf = (id) => [...handlers, ...intercessors].find((h) => h.id === id)?.full_name
      || (id === row.assigned_to ? row.assignee?.full_name : null) || '—';
    const el = document.createElement('div');
    el.className = 'border border-slate-200 rounded-lg p-3';
    const contactBits = [];
    if ((row.source === 'public_link' && !row.is_anonymous) || row.source === 'newcomer') {
      if (row.phone) contactBits.push(escapeHtml(row.phone));
      if (row.email) contactBits.push(escapeHtml(row.email));
      if (row.wants_contact) contactBits.push(`<span class="text-indigo-600 font-medium">${t('prayerRequest.wantsContact')}</span>`);
    }
    el.innerHTML = `
      <div class="flex items-start justify-between gap-3">
        <div>
          <div class="font-medium text-slate-800 flex items-center gap-1.5">
            ${row.is_private ? `<span title="${t('prayerRequest.keepPrivate')}">🔒</span>` : ''}
            ${submitterName(row)}
          </div>
          ${contactBits.length > 0 ? `<div class="text-xs text-slate-500">${contactBits.join(' · ')}</div>` : ''}
          <div class="text-xs text-slate-400">${escapeHtml(new Date(row.created_at).toLocaleDateString(appLocale()))}</div>
          <p class="text-sm text-slate-600 mt-1">${escapeHtml(row.request_text)}</p>
        </div>
        <button type="button" data-action="mark-prayed"
                class="px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-medium hover:bg-emerald-700 whitespace-nowrap">
          ${t('prayerRequest.markPrayed')}
        </button>
      </div>
      <div class="mt-2">
        <label class="block text-xs font-medium text-slate-500 mb-1">${t('prayerRequest.assignTo')}</label>
        <div data-el="assignees" class="flex flex-wrap gap-1.5 mb-1.5">${[...viaDept].map(([id, n]) => `<span class="inline-flex items-center gap-1 rounded-full bg-amber-50 text-amber-900 text-xs font-semibold pl-2.5 pr-1 py-1">👥 ${escapeHtml(deptName(id))} (${n})<button type="button" data-remove-dept="${id}" class="w-5 h-5 rounded-full hover:bg-amber-100 leading-none" aria-label="${escapeHtml(t('prayerRequest.removePerson'))}">×</button></span>`).join('')}${chosen.length || viaDept.size
          ? chosen.map((id) => `<span class="inline-flex items-center gap-1 rounded-full bg-indigo-50 text-indigo-800 text-xs font-medium pl-2.5 pr-1 py-1">${escapeHtml(nameOf(id))}<button type="button" data-remove="${id}" class="w-5 h-5 rounded-full hover:bg-indigo-100 leading-none" aria-label="${escapeHtml(t('prayerRequest.removePerson'))}">×</button></span>`).join('')
          : `<span class="text-xs text-slate-400">${t('prayerRequest.unassigned')}</span>`}</div>
        <select data-el="assign-select" class="border border-slate-300 rounded-lg px-2 py-1 text-sm">
          <option value="">+ ${t('prayerRequest.addPerson')}</option>
          ${(() => {
            const opt = (h) => chosen.includes(h.id) ? '' : `<option value="${h.id}">${escapeHtml(h.full_name || '—')}</option>`;
            // A private request stays with the pastoral team.
            if (row.is_private || intercessors.length === 0) return handlers.map(opt).join('');
            return `<optgroup label="${escapeHtml(t('prayerRequest.groupPastoral'))}">${handlers.map(opt).join('')}</optgroup>`
              + `<optgroup label="${escapeHtml(t('prayerRequest.groupIntercessors'))}">${intercessors.map(opt).join('')}</optgroup>`;
          })()}
        </select>
        ${row.is_private || !ministries.length ? '' : `<select data-el="assign-ministry" class="border border-slate-300 rounded-lg px-2 py-1 text-sm mt-1.5 sm:mt-0 sm:ml-1.5">
          <option value="">+ ${t('prayerRequest.addMinistry')}</option>
          ${ministries.filter((d) => !viaDept.has(d.id)).map((d) => `<option value="${d.id}">${escapeHtml(d.name)}</option>`).join('')}
        </select>`}
      </div>
      <div class="mt-2">
        <textarea data-el="admin-note" rows="2" placeholder="${t('prayerRequest.notePlaceholder')}"
                  class="w-full border border-slate-200 rounded-lg px-2 py-1.5 text-sm">${row.admin_note ? escapeHtml(row.admin_note) : ''}</textarea>
        <div class="flex items-center gap-2 mt-1">
          <button type="button" data-action="save-note"
                  class="px-2.5 py-1 rounded-lg border border-slate-300 text-xs font-medium text-slate-600 hover:bg-slate-50">
            ${t('common.saveNote')}
          </button>
          <span data-el="note-status" class="text-xs text-slate-500"></span>
        </div>
      </div>
      <p data-el="row-status" class="text-xs text-rose-600 mt-1"></p>
    `;

    el.querySelector('[data-action="mark-prayed"]').addEventListener('click', () => markPrayed(row.id, el));
    el.querySelector('[data-action="save-note"]').addEventListener('click', () => saveNote(row.id, el));
    el.querySelector('[data-el="assign-select"]').addEventListener('change', (e) => {
      if (e.target.value) setAssignees(row, [...chosen, e.target.value], el);
    });
    el.querySelectorAll('[data-remove]').forEach((b) => b.addEventListener('click', () => setAssignees(row, chosen.filter((id) => id !== b.dataset.remove), el)));
    el.querySelector('[data-el="assign-ministry"]')?.addEventListener('change', (e) => {
      if (e.target.value) ministryAssign(row, e.target.value, 'assign_prayer_to_ministry', el);
    });
    el.querySelectorAll('[data-remove-dept]').forEach((b) => b.addEventListener('click', () => ministryAssign(row, b.dataset.removeDept, 'unassign_prayer_ministry', el)));
    return el;
  }

  // A request can be given to several people (sql/204); each new one is
  // alerted and finds it in My tasks.
  async function setAssignees(row, ids, el) {
    const { error } = await supabase.rpc('set_prayer_assignees', { p_request_id: row.id, p_user_ids: ids });
    if (error) {
      el.querySelector('[data-el="row-status"]').textContent = t('common.saveFailed', { message: error.message });
      return;
    }
    row.assignees = [...(row.assignees || []).filter((a) => a.via_department_id && !ids.includes(a.user_id)), ...ids.map((user_id) => ({ user_id }))];
    el.replaceWith(buildRow(row));
  }

  // The whole ministry at once (sql/206): every approved member is added
  // and alerted; removing it takes them all off again.
  async function ministryAssign(row, departmentId, fn, el) {
    const { error } = await supabase.rpc(fn, { p_request_id: row.id, p_department_id: departmentId });
    if (error) {
      el.querySelector('[data-el="row-status"]').textContent = t('common.saveFailed', { message: error.message });
      return;
    }
    const { data } = await supabase.from('prayer_request_assignees').select('user_id, via_department_id').eq('prayer_request_id', row.id);
    row.assignees = data || [];
    el.replaceWith(buildRow(row));
  }

  async function assignTo(id, assigneeId, el) {
    const { error } = await supabase.from('prayer_requests').update({ assigned_to: assigneeId }).eq('id', id);
    if (error) {
      el.querySelector('[data-el="row-status"]').textContent = t('common.saveFailed', { message: error.message });
    }
  }

  async function saveNote(id, el) {
    const noteEl = el.querySelector('[data-el="admin-note"]');
    const statusEl = el.querySelector('[data-el="note-status"]');
    statusEl.className = 'text-xs text-slate-500';
    statusEl.textContent = t('common.saving');
    const { error } = await supabase
      .from('prayer_requests')
      .update({ admin_note: noteEl.value.trim() || null })
      .eq('id', id);
    if (error) {
      statusEl.className = 'text-xs text-rose-600';
      statusEl.textContent = t('common.saveFailed', { message: error.message });
      return;
    }
    statusEl.className = 'text-xs text-emerald-600';
    statusEl.textContent = t('common.saved');
  }

  async function markPrayed(id, el) {
    const { error } = await supabase.rpc('mark_prayer_request_prayed', { p_request_id: id });
    if (error) {
      el.querySelector('[data-el="row-status"]').textContent = t('prayerRequest.markFailed', { message: error.message });
      return;
    }
    load();
  }
}

export function createPrayerRequestQueueModal({ supabase }) {
  const root = document.createElement('div');
  root.className = 'fixed inset-0 z-50 hidden items-center justify-center bg-black/50 p-4';
  root.innerHTML = `
    <div class="bg-white rounded-xl shadow-xl w-full max-w-2xl max-h-[85vh] overflow-y-auto p-6">
      <div class="flex items-center justify-between mb-4">
        <h2 class="text-xl font-bold">${t('prayerRequest.queueTitle')}</h2>
        <button type="button" data-action="close" class="text-slate-400 hover:text-slate-600 text-2xl leading-none">&times;</button>
      </div>
      <div data-el="body"></div>
    </div>
  `;
  document.body.appendChild(root);

  root.querySelectorAll('[data-action="close"]').forEach((btn) => btn.addEventListener('click', close));
  root.addEventListener('click', (e) => { if (e.target === root) close(); });

  function open() {
    root.classList.remove('hidden');
    root.classList.add('flex');
    renderPrayerRequestQueue(root.querySelector('[data-el="body"]'), { supabase });
  }

  function close() {
    root.classList.add('hidden');
    root.classList.remove('flex');
  }

  return { open, root };
}

function statusBadge(status) {
  const styles = { pending: 'bg-slate-100 text-slate-600', prayed: 'bg-emerald-100 text-emerald-700' };
  return `<span class="px-2 py-0.5 rounded-full text-xs font-medium ${styles[status] || styles.pending}">${t(`prayerRequest.status.${status}`)}</span>`;
}

function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
}
