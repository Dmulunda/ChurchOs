// "My tasks" (sql/199) — for every member: everything given to me —
// prayer requests, visitors to follow up, pastoral visits, urgent
// prayer cases shared with me, documents and any other task — with
// Done and Transfer (to any member). "Give a task" hands something new
// to someone. The badge on the menu counts what is still open.
import { getEffectiveSupabase } from './departments.js';
import { t, formatDate } from './i18n.js';
import { createGuestOnboardingModal } from './components/guestOnboardingHub.js';
import { createUrgentPrayerCasesModal } from './components/urgentPrayerCases.js';

const KIND_ICON = { prayer: '🙏', guest: '🤝', visit: '🏠', urgent: '🚨', document: '📄', other: '📌' };

async function loadMyTasks(supabase, me) {
  const safe = (p) => p.then((r) => (r.error ? { data: [] } : r)).catch(() => ({ data: [] }));
  const [prayers, guests, visits, urgent, assignments] = await Promise.all([
    // Prayer requests given to me, alone or with others (sql/204).
    safe(supabase.from('prayer_request_assignees').select('prayer:prayer_requests!inner ( id, request_text, is_private, is_anonymous, name, created_at, admin_note, status )').eq('user_id', me).eq('prayer.status', 'pending')
      .then((r) => (r.error ? supabase.from('prayer_requests').select('id, request_text, is_private, is_anonymous, name, created_at, admin_note').eq('assigned_to', me).eq('status', 'pending').order('created_at')
        : { data: (r.data || []).map((x) => x.prayer).filter(Boolean), error: null }))),
    safe(supabase.from('guest_follow_ups').select('id, full_name, phone, created_at, last_contact_at, assigned_department_id').eq('assigned_to', me).is('removed_at', null).is('graduated_at', null).is('follow_up_completed_at', null).order('created_at')),
    safe(supabase.from('pastoral_visits').select('id, person_name, visit_type, reason, location, planned_on, planned_time').eq('assigned_to', me).eq('status', 'planned').order('planned_on')),
    safe(supabase.from('urgent_prayer_case_viewers').select('case_id, created_at, case:urgent_prayer_cases ( id, person_name, need_description, status )').eq('user_id', me)),
    safe(supabase.from('task_assignments').select('id, kind, ref_id, title, note, created_at, assigned_by, from:profiles!assigned_by ( full_name )').eq('assigned_to', me).eq('status', 'open').order('created_at', { ascending: false })),
  ]);
  const items = [];
  (prayers.data || []).forEach((p) => items.push({
    kind: 'prayer', id: p.id, at: p.created_at,
    title: p.is_private ? t('tasks.privatePrayer') : (p.is_anonymous ? t('tasks.anonymousPrayer') : (p.name || t('tasks.prayer'))),
    text: p.request_text, extra: p.admin_note,
  }));
  (guests.data || []).forEach((g) => items.push({
    kind: 'guest', id: g.id, at: g.created_at, title: g.full_name, phone: g.phone,
    text: g.last_contact_at ? t('tasks.lastContact', { date: formatDate(g.last_contact_at) }) : t('tasks.notContacted'),
  }));
  (visits.data || []).forEach((v) => items.push({
    kind: 'visit', id: v.id, at: v.planned_on, title: v.person_name,
    text: [v.planned_on ? formatDate(v.planned_on) : '', v.planned_time ? v.planned_time.slice(0, 5) : '', v.location, v.reason].filter(Boolean).join(' · '),
  }));
  (urgent.data || []).filter((u) => u.case && u.case.status !== 'closed' && u.case.status !== 'resolved').forEach((u) => items.push({
    kind: 'urgent', id: u.case.id, at: u.created_at, title: u.case.person_name, text: u.case.need_description,
  }));
  (assignments.data || []).forEach((a) => items.push({
    kind: 'assignment', sub: a.kind, id: a.id, refId: a.ref_id, at: a.created_at, title: a.title, text: a.note,
    from: a.from?.full_name,
  }));
  return items;
}

// Count for the menu badge.
export async function refreshMyTasksBadge() {
  const supabase = getEffectiveSupabase();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return;
  const items = await loadMyTasks(supabase, user.id);
  document.querySelectorAll('[data-tab-target="my-tasks"] [data-tasks-badge]').forEach((el) => {
    el.textContent = items.length ? String(items.length) : '';
    el.classList.toggle('hidden', !items.length);
  });
}

export async function renderMyTasksTab() {
  const supabase = getEffectiveSupabase();
  const container = document.querySelector('#my-tasks-content');
  container.innerHTML = `<p class="text-slate-500">${t('common.loading')}</p>`;
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return;
  const me = user.id;

  const items = await loadMyTasks(supabase, me);
  refreshMyTasksBadge();

  container.innerHTML = `
    <div class="flex flex-wrap items-center justify-between gap-2 mb-4">
      <p class="text-sm text-slate-600">${esc(t('tasks.intro'))}</p>
      <button type="button" data-give class="px-3 py-2 rounded-lg bg-indigo-600 text-white text-sm font-medium hover:bg-indigo-700">+ ${esc(t('tasks.give'))}</button>
    </div>
    <div data-list class="space-y-3"></div>
    <section class="mt-8">
      <h2 class="text-sm font-semibold text-slate-700 mb-2">${esc(t('tasks.givenByMe'))}</h2>
      <div data-sent class="space-y-2"></div>
    </section>`;
  container.querySelector('[data-give]').addEventListener('click', () => openGiveTask(supabase, me));

  const list = container.querySelector('[data-list]');
  if (!items.length) {
    list.innerHTML = `<div class="bg-white rounded-xl shadow p-6 text-center text-slate-500">✅ ${esc(t('tasks.none'))}</div>`;
  }
  items.forEach((it) => {
    const card = document.createElement('article');
    card.className = 'bg-white rounded-xl shadow p-4';
    const typeLabel = t(`tasks.kind.${it.kind === 'assignment' ? it.sub : it.kind}`);
    card.innerHTML = `
      <div class="flex items-start gap-3">
        <div class="text-2xl leading-none">${KIND_ICON[it.kind === 'assignment' ? it.sub : it.kind] || '📌'}</div>
        <div class="min-w-0 flex-1">
          <p class="text-[11px] font-semibold uppercase tracking-wide text-indigo-700">${esc(typeLabel)}</p>
          <p class="font-semibold text-slate-900">${esc(it.title)}</p>
          ${it.text ? `<p class="text-sm text-slate-600 whitespace-pre-line break-words mt-0.5">${esc(it.text)}</p>` : ''}
          ${it.extra ? `<p class="text-xs text-slate-500 whitespace-pre-line mt-1">${esc(it.extra)}</p>` : ''}
          <p class="text-xs text-slate-400 mt-1">${it.from ? `${esc(t('tasks.from', { name: it.from }))} · ` : ''}${it.at ? esc(formatDate(it.at)) : ''}</p>
        </div>
      </div>
      <div class="flex flex-wrap gap-2 mt-3">
        ${openButton(it)}
        ${it.kind !== 'urgent' ? `<button type="button" data-done class="px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-sm font-medium">✓ ${esc(t(it.kind === 'prayer' ? 'tasks.prayed' : 'tasks.done'))}</button>` : ''}
        <button type="button" data-transfer class="px-3 py-1.5 rounded-lg border border-slate-300 text-sm font-medium text-slate-700">➡️ ${esc(t(it.kind === 'urgent' ? 'tasks.share' : 'tasks.transfer'))}</button>
      </div>
      <p data-msg class="text-sm text-rose-600 mt-1"></p>`;
    card.querySelector('[data-open]')?.addEventListener('click', () => openItem(supabase, me, it));
    card.querySelector('[data-done]')?.addEventListener('click', async (e) => {
      e.target.disabled = true;
      const kind = it.kind === 'assignment' ? 'assignment' : it.kind;
      const { error } = await supabase.rpc('complete_task', { p_kind: kind, p_id: it.id });
      if (error) { card.querySelector('[data-msg]').textContent = error.message; e.target.disabled = false; return; }
      renderMyTasksTab();
    });
    card.querySelector('[data-transfer]').addEventListener('click', () => {
      openPersonPicker(supabase, {
        title: t(it.kind === 'urgent' ? 'tasks.shareWith' : 'tasks.transferTo', { name: it.title }),
        exclude: me,
        onPick: async (personId, note) => {
          const { error } = await supabase.rpc('transfer_task', { p_kind: it.kind, p_id: it.id, p_to: personId, p_note: note || null });
          if (error) return error.message;
          renderMyTasksTab();
          return null;
        },
      });
    });
    list.appendChild(card);
  });

  // What I gave to others and is still open.
  const sentEl = container.querySelector('[data-sent]');
  const { data: sent } = await supabase.from('task_assignments')
    .select('id, title, status, created_at, to:profiles!assigned_to ( full_name )')
    .eq('assigned_by', me).neq('assigned_to', me).order('created_at', { ascending: false }).limit(30);
  sentEl.innerHTML = (sent || []).length
    ? sent.map((s) => `<div class="bg-white rounded-lg border border-slate-200 px-3 py-2 text-sm flex justify-between gap-2">
        <span class="min-w-0 truncate">${esc(s.title)} → ${esc(s.to?.full_name || '')}</span>
        <span class="shrink-0 text-xs ${s.status === 'done' ? 'text-emerald-700' : 'text-amber-700'}">${esc(t(`tasks.status.${s.status}`))}</span></div>`).join('')
    : `<p class="text-sm text-slate-400">${esc(t('tasks.noneGiven'))}</p>`;
}

function openButton(it) {
  if (it.kind === 'prayer') return '';
  if (it.kind === 'assignment' && it.sub !== 'document') return '';
  return `<button type="button" data-open class="px-3 py-1.5 rounded-lg bg-indigo-50 text-indigo-700 text-sm font-medium">${esc(t('tasks.open'))}</button>`;
}

async function openItem(supabase, me, it) {
  if (it.kind === 'guest') {
    createGuestOnboardingModal({ supabase, currentUserId: me, scope: { type: 'department', departmentId: it.deptId || null, all: true, canAssign: false }, focusId: it.id }).open();
  } else if (it.kind === 'urgent') {
    createUrgentPrayerCasesModal({ supabase, currentUserId: me }).open();
  } else if (it.kind === 'visit') {
    window.dispatchEvent(new CustomEvent('cop:open-link', { detail: './?open=visits' }));
  } else if (it.kind === 'assignment' && it.sub === 'document' && it.refId) {
    const { data: doc, error } = await supabase.from('church_documents').select('kind, url, file_path, file_name').eq('id', it.refId).maybeSingle();
    if (error || !doc) { window.alert(t('tasks.docGone')); return; }
    if (doc.kind === 'link' && doc.url) { window.open(doc.url, '_blank', 'noopener'); return; }
    if (doc.file_path) {
      const win = window.open('', '_blank');
      const { data } = await supabase.storage.from('church-documents').createSignedUrl(doc.file_path, 600);
      if (data?.signedUrl) { if (win) win.location.href = data.signedUrl; else window.location.href = data.signedUrl; } else win?.close();
      return;
    }
    window.dispatchEvent(new CustomEvent('cop:open-link', { detail: './?open=documents' }));
  }
}

// Search any active member; returns their id and an optional note.
export function openPersonPicker(supabase, { title, exclude, onPick, withTitle = false }) {
  const root = document.createElement('div');
  root.className = 'fixed inset-0 z-[55] bg-black/50 flex items-stretch sm:items-center justify-center sm:p-4';
  root.innerHTML = `
    <div class="bg-white w-full sm:max-w-md sm:rounded-xl shadow-xl flex flex-col max-h-full">
      <div class="flex items-center justify-between px-4 py-3 border-b border-slate-100">
        <h2 class="font-bold text-slate-900 truncate">${esc(title)}</h2>
        <button type="button" data-close class="text-slate-400 text-2xl leading-none" aria-label="${esc(t('pushPrompt.close'))}">&times;</button>
      </div>
      <div class="p-4 space-y-3 overflow-y-auto">
        ${withTitle ? `<input data-title maxlength="200" placeholder="${esc(t('tasks.taskTitle'))}" class="w-full border border-slate-300 rounded-lg px-3 py-2 text-base sm:text-sm" />` : ''}
        <input data-search type="search" placeholder="${esc(t('tasks.searchPerson'))}" class="w-full border border-slate-300 rounded-lg px-3 py-2 text-base sm:text-sm" />
        <ul data-results class="max-h-56 overflow-y-auto divide-y divide-slate-100 border border-slate-200 rounded-lg"></ul>
        <p data-picked class="text-sm text-slate-700"></p>
        <textarea data-note rows="2" maxlength="1000" placeholder="${esc(t('tasks.notePlaceholder'))}" class="w-full border border-slate-300 rounded-lg px-3 py-2 text-base sm:text-sm"></textarea>
        <p data-msg class="text-sm text-rose-600"></p>
        <button type="button" data-send disabled class="w-full px-4 py-2.5 rounded-lg bg-indigo-600 text-white font-semibold disabled:opacity-40">${esc(t('tasks.send'))}</button>
      </div>
    </div>`;
  document.body.appendChild(root);
  const close = () => root.remove();
  root.querySelector('[data-close]').addEventListener('click', close);
  root.addEventListener('click', (e) => { if (e.target === root) close(); });

  let people = [];
  let picked = null;
  const results = root.querySelector('[data-results]');
  const draw = () => {
    const q = root.querySelector('[data-search]').value.trim().toLowerCase();
    const shown = people.filter((p) => p.id !== exclude && (!q || (p.full_name || '').toLowerCase().includes(q))).slice(0, 40);
    results.innerHTML = shown.map((p) => `<li><button type="button" data-id="${p.id}" class="w-full text-left px-3 py-2 text-sm hover:bg-indigo-50 ${picked === p.id ? 'bg-indigo-100 font-semibold' : ''}">${esc(p.full_name || '—')}</button></li>`).join('')
      || `<li class="px-3 py-2 text-sm text-slate-400">${esc(t('tasks.noPerson'))}</li>`;
  };
  results.addEventListener('click', (e) => {
    const b = e.target.closest('[data-id]');
    if (!b) return;
    picked = b.dataset.id;
    root.querySelector('[data-picked]').textContent = `➡️ ${people.find((p) => p.id === picked)?.full_name || ''}`;
    root.querySelector('[data-send]').disabled = false;
    draw();
  });
  root.querySelector('[data-search]').addEventListener('input', draw);
  supabase.from('profiles').select('id, full_name').is('removed_at', null).order('full_name').then(({ data }) => { people = data || []; draw(); });
  root.querySelector('[data-search]').focus();

  root.querySelector('[data-send]').addEventListener('click', async (e) => {
    if (!picked) return;
    const taskTitle = withTitle ? root.querySelector('[data-title]').value.trim() : null;
    if (withTitle && !taskTitle) { root.querySelector('[data-msg]').textContent = t('tasks.needTitle'); return; }
    e.target.disabled = true;
    const err = await onPick(picked, root.querySelector('[data-note]').value.trim(), taskTitle);
    if (err) { root.querySelector('[data-msg]').textContent = err; e.target.disabled = false; return; }
    close();
  });
}

function openGiveTask(supabase, me) {
  openPersonPicker(supabase, {
    title: t('tasks.give'),
    exclude: null,
    withTitle: true,
    onPick: async (personId, note, title) => {
      const { error } = await supabase.from('task_assignments').insert({ kind: 'other', title, note: note || null, assigned_to: personId, assigned_by: me });
      if (error) return error.message;
      renderMyTasksTab();
      return null;
    },
  });
}

function esc(str) {
  return String(str ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
