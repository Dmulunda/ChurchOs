// Meetings tab of Messages (sql/176).
//
// Upcoming meetings I'm invited to (and the last 30 days), each with:
// date and time, where (video / link / place), organizer, my answer
// (Yes / Maybe / No), how many said yes/maybe/no, and a Join button
// that works from 15 minutes before until 30 minutes after the end.
// Video meetings open a private Jitsi room in its own tab (screen
// sharing is in Jitsi's toolbar). Hosts can change the time, add
// people, make co-hosts and cancel. "+ Schedule a meeting" invites
// people, whole departments (leaders) and private groups.
import { t, appLocale } from '../i18n.js';
import { openMeetingWindow, navigateMeetingWindow } from './videoMeeting.js';
import { confirmDialog } from './confirmDialog.js';

function esc(str) {
  const div = document.createElement('div');
  div.textContent = str == null ? '' : String(str);
  return div.innerHTML;
}
function fmtDay(d) {
  try { return new Intl.DateTimeFormat(appLocale(), { weekday: 'long', day: 'numeric', month: 'long' }).format(d); } catch { return d.toDateString(); }
}
function fmtTime(d) {
  try { return new Intl.DateTimeFormat(appLocale(), { timeStyle: 'short' }).format(d); } catch { return d.toLocaleTimeString(); }
}
function pad(n) { return String(n).padStart(2, '0'); }
function localDateValue(d) { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
function localTimeValue(d) { return `${pad(d.getHours())}:${pad(d.getMinutes())}`; }

const ERRORS = {
  not_allowed_person: 'meet.errPerson',
  not_allowed_department: 'meet.errDepartment',
  not_allowed_group: 'meet.errGroup',
  starts_in_past: 'meet.errPast',
  not_host: 'meet.errHost',
};
function errorText(error) {
  const key = Object.keys(ERRORS).find((k) => (error?.message || '').includes(k));
  return key ? t(ERRORS[key]) : (error?.message || String(error));
}

export function createMeetingsPanel({ supabase, me, names, loadNames, personPicker, panel, onBack, subHeader }) {
  async function render(body) {
    const since = new Date(Date.now() - 30 * 86400000).toISOString();
    const { data: mine, error } = await supabase.from('meeting_invitees')
      .select('role, response, meeting:meetings ( id, title, description, starts_at, duration_minutes, location_kind, external_link, place, room_name, created_by, cancelled_at )')
      .eq('user_id', me);
    if (error) { body.innerHTML = `<p class="p-4 text-sm text-rose-600">${esc(error.message)}</p>`; return; }
    const rows = (mine || []).filter((r) => r.meeting && r.meeting.starts_at >= since);
    const ids = rows.map((r) => r.meeting.id);
    let all = [];
    if (ids.length) {
      const { data } = await supabase.from('meeting_invitees').select('meeting_id, user_id, role, response').in('meeting_id', ids);
      all = data || [];
    }
    await loadNames(rows.map((r) => r.meeting.created_by).concat([me]));
    const now = Date.now();
    const endOf = (m) => new Date(m.starts_at).getTime() + m.duration_minutes * 60000;
    const upcoming = rows.filter((r) => endOf(r.meeting) + 30 * 60000 >= now).sort((a, b) => a.meeting.starts_at.localeCompare(b.meeting.starts_at));
    const past = rows.filter((r) => endOf(r.meeting) + 30 * 60000 < now).sort((a, b) => b.meeting.starts_at.localeCompare(a.meeting.starts_at));

    const card = (r) => {
      const m = r.meeting;
      const start = new Date(m.starts_at);
      const end = new Date(endOf(m));
      const inv = all.filter((x) => x.meeting_id === m.id);
      const yes = inv.filter((x) => x.response === 'yes').length;
      const maybe = inv.filter((x) => x.response === 'maybe').length;
      const no = inv.filter((x) => x.response === 'no').length;
      const waiting = inv.filter((x) => x.response === 'pending').length;
      const joinOpen = !m.cancelled_at && now >= start.getTime() - 15 * 60000 && now <= end.getTime() + 30 * 60000;
      const where = m.location_kind === 'online' ? `🎥 ${t('meet.video')}`
        : m.location_kind === 'link' ? `🔗 ${t('meet.link')}` : `📍 ${esc(m.place || t('meet.inPerson'))}`;
      const isHost = r.role === 'host';
      return `<article class="border ${m.cancelled_at ? 'border-rose-200 bg-rose-50/50' : 'border-slate-200 bg-white'} rounded-xl p-3" data-meeting="${m.id}">
        <div class="flex items-start gap-3">
          <div class="shrink-0 w-12 text-center rounded-lg bg-indigo-50 text-indigo-700 py-1">
            <p class="text-[10px] font-semibold uppercase">${esc(start.toLocaleString(appLocale(), { month: 'short' }))}</p>
            <p class="text-lg font-bold leading-none">${start.getDate()}</p>
          </div>
          <div class="flex-1 min-w-0">
            <p class="font-semibold text-slate-900 ${m.cancelled_at ? 'line-through' : ''}">${esc(m.title)}</p>
            <p class="text-xs text-slate-500">${esc(fmtDay(start))} · ${esc(fmtTime(start))}–${esc(fmtTime(end))}</p>
            <p class="text-xs text-slate-500">${where} · ${esc(t('meet.by', { name: names.get(m.created_by) || '—' }))}${isHost ? ` · <b class="text-emerald-700">${esc(t('meet.host'))}</b>` : ''}</p>
            ${m.cancelled_at ? `<p class="text-xs font-semibold text-rose-700 mt-1">${esc(t('meet.cancelled'))}</p>` : `
            <p class="text-[11px] text-slate-500 mt-1">✅ ${yes} · 🤔 ${maybe} · ❌ ${no} · ⏳ ${waiting}</p>`}
          </div>
        </div>
        ${m.cancelled_at ? '' : `
        <div class="flex flex-wrap items-center gap-1.5 mt-2">
          ${['yes', 'maybe', 'no'].map((k) => `<button type="button" data-answer="${k}" class="px-2.5 py-1 rounded-full text-xs font-medium border ${r.response === k ? 'bg-indigo-600 border-indigo-600 text-white' : 'border-slate-300 text-slate-600'}">${esc(t(`meet.answer.${k}`))}</button>`).join('')}
          <span class="flex-1"></span>
          ${m.location_kind === 'in_person' ? '' : `<button type="button" data-join class="px-3 py-1.5 rounded-lg text-sm font-semibold ${joinOpen ? 'bg-emerald-600 text-white' : 'bg-slate-100 text-slate-400'}" ${joinOpen ? '' : 'disabled'} title="${esc(joinOpen ? '' : t('meet.joinLater'))}">▶ ${esc(t('meet.join'))}</button>`}
        </div>
        ${joinOpen || m.location_kind === 'in_person' ? '' : `<p class="text-[11px] text-slate-400 mt-1 text-right">${esc(t('meet.joinLater'))}</p>`}`}
        <button type="button" data-details class="mt-2 text-xs font-medium text-indigo-600">${esc(t('meet.details'))} ▾</button>
        <div data-detail-slot></div>
      </article>`;
    };

    body.innerHTML = `
      <div class="px-3 py-3"><button type="button" data-schedule class="w-full py-2 rounded-xl bg-indigo-600 text-white text-sm font-semibold">+ ${esc(t('meet.schedule'))}</button></div>
      <div class="px-3 space-y-3">${upcoming.length ? upcoming.map(card).join('') : `<p class="py-6 text-center text-sm text-slate-500">${esc(t('meet.none'))}</p>`}</div>
      ${past.length ? `<details class="px-3 py-3"><summary class="text-xs font-bold uppercase tracking-wide text-slate-500 cursor-pointer">${esc(t('meet.past'))} (${past.length})</summary>
        <div class="space-y-3 mt-2 opacity-80">${past.map(card).join('')}</div></details>` : ''}`;

    body.querySelector('[data-schedule]').addEventListener('click', () => showForm());
    body.querySelectorAll('[data-meeting]').forEach((el) => {
      const r = rows.find((x) => x.meeting.id === el.dataset.meeting);
      el.querySelectorAll('[data-answer]').forEach((b) => b.addEventListener('click', async () => {
        const { error: e } = await supabase.rpc('respond_meeting', { p_meeting: r.meeting.id, p_response: b.dataset.answer });
        if (e) alert(errorText(e)); else render(body);
      }));
      el.querySelector('[data-join]')?.addEventListener('click', () => join(r.meeting));
      el.querySelector('[data-details]').addEventListener('click', () => toggleDetails(el, r, all.filter((x) => x.meeting_id === r.meeting.id), body));
    });
  }

  function join(m) {
    if (m.location_kind === 'link' && m.external_link) { window.open(m.external_link, '_blank', 'noopener'); return; }
    const win = openMeetingWindow();
    navigateMeetingWindow(win, { roomName: m.room_name, displayName: names.get(me) || '' });
  }

  async function toggleDetails(el, r, invitees, body) {
    const slot = el.querySelector('[data-detail-slot]');
    if (slot.innerHTML) { slot.innerHTML = ''; return; }
    const m = r.meeting;
    const isHost = r.role === 'host';
    await loadNames(invitees.map((x) => x.user_id));
    const icon = { yes: '✅', maybe: '🤔', no: '❌', pending: '⏳' };
    const sorted = [...invitees].sort((a, b) => (a.role === b.role ? (names.get(a.user_id) || '').localeCompare(names.get(b.user_id) || '') : a.role === 'host' ? -1 : 1));
    slot.innerHTML = `<div class="mt-2 pt-2 border-t border-slate-100 space-y-2">
      ${m.description ? `<p class="text-sm text-slate-700 whitespace-pre-line">${esc(m.description)}</p>` : ''}
      ${m.location_kind === 'link' && m.external_link ? `<p class="text-xs break-all"><a class="text-indigo-600 underline" href="${esc(m.external_link)}" target="_blank" rel="noopener">${esc(m.external_link)}</a></p>` : ''}
      ${m.location_kind === 'online' ? `<p class="text-[11px] text-slate-500">${esc(t('meet.videoHint'))}</p>` : ''}
      <ul class="divide-y divide-slate-100">${sorted.map((x) => `
        <li class="flex items-center gap-2 py-1.5 text-sm">
          <span>${icon[x.response] || '⏳'}</span>
          <span class="flex-1 text-slate-800">${esc(names.get(x.user_id) || '—')}${x.role === 'host' ? ` <span class="text-[11px] font-semibold text-emerald-700">${esc(t('meet.host'))}</span>` : ''}</span>
          ${isHost && !m.cancelled_at && x.user_id !== me && x.user_id !== m.created_by ? `<button type="button" data-cohost="${x.user_id}" data-to="${x.role === 'host' ? 'participant' : 'host'}" class="text-[11px] px-2 py-0.5 rounded border border-slate-200">${esc(x.role === 'host' ? t('meet.removeCohost') : t('meet.makeCohost'))}</button>` : ''}
        </li>`).join('')}</ul>
      ${isHost && !m.cancelled_at ? `<div class="flex flex-wrap gap-2 pt-1">
        <button type="button" data-edit class="px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-semibold">${esc(t('meet.changeTime'))}</button>
        <button type="button" data-add class="px-3 py-1.5 rounded-lg border border-emerald-300 text-emerald-700 text-xs font-semibold">+ ${esc(t('meet.invite'))}</button>
        <button type="button" data-cancel class="px-3 py-1.5 rounded-lg border border-rose-300 text-rose-700 text-xs font-semibold">${esc(t('meet.cancel'))}</button>
      </div><div data-host-slot></div>` : ''}
    </div>`;
    slot.querySelectorAll('[data-cohost]').forEach((b) => b.addEventListener('click', async () => {
      const { error } = await supabase.rpc('set_meeting_role', { p_meeting: m.id, p_user: b.dataset.cohost, p_role: b.dataset.to });
      if (error) alert(errorText(error)); else render(body);
    }));
    slot.querySelector('[data-cancel]')?.addEventListener('click', async () => {
      if (!(await confirmDialog({ message: t('meet.confirmCancel') }))) return;
      const { error } = await supabase.rpc('cancel_meeting', { p_meeting: m.id });
      if (error) alert(errorText(error)); else render(body);
    });
    slot.querySelector('[data-edit]')?.addEventListener('click', () => {
      const hostSlot = slot.querySelector('[data-host-slot]');
      const start = new Date(m.starts_at);
      hostSlot.innerHTML = `<div class="mt-2 p-2 rounded-lg bg-slate-50 grid grid-cols-3 gap-2">
        <input type="date" data-d value="${localDateValue(start)}" class="col-span-3 sm:col-span-1 border border-slate-300 rounded-lg px-2 py-1.5 text-sm" />
        <input type="time" data-t value="${localTimeValue(start)}" class="border border-slate-300 rounded-lg px-2 py-1.5 text-sm" />
        <select data-dur class="border border-slate-300 rounded-lg px-2 py-1.5 text-sm">${[15, 30, 45, 60, 90, 120, 180].map((n) => `<option value="${n}" ${n === m.duration_minutes ? 'selected' : ''}>${n} min</option>`).join('')}</select>
        <button type="button" data-save class="col-span-3 py-1.5 rounded-lg bg-indigo-600 text-white text-sm font-semibold">${esc(t('chat.save'))}</button></div>`;
      hostSlot.querySelector('[data-save]').addEventListener('click', async () => {
        const d = hostSlot.querySelector('[data-d]').value;
        const tm = hostSlot.querySelector('[data-t]').value;
        if (!d || !tm) return;
        const when = new Date(`${d}T${tm}`);
        const { error } = await supabase.from('meetings').update({ starts_at: when.toISOString(), duration_minutes: Number(hostSlot.querySelector('[data-dur]').value) }).eq('id', m.id);
        if (error) alert(errorText(error)); else render(body);
      });
    });
    slot.querySelector('[data-add]')?.addEventListener('click', async () => {
      const hostSlot = slot.querySelector('[data-host-slot]');
      hostSlot.innerHTML = '<div class="mt-2 p-2 rounded-lg bg-emerald-50/50 border border-emerald-200"><div data-targets></div><button type="button" data-go class="mt-2 w-full py-1.5 rounded-lg bg-emerald-600 text-white text-sm font-semibold"></button><p data-status class="text-xs text-rose-600 mt-1"></p></div>';
      const pick = await inviteTargets(hostSlot.querySelector('[data-targets]'), invitees.map((x) => x.user_id));
      const go = hostSlot.querySelector('[data-go]');
      go.textContent = t('meet.invite');
      go.addEventListener('click', async () => {
        const sel = pick();
        const { error } = await supabase.rpc('add_meeting_invitees', { p_meeting: m.id, p_people: sel.people, p_departments: sel.departments, p_groups: sel.groups });
        if (error) { hostSlot.querySelector('[data-status]').textContent = errorText(error); return; }
        render(body);
      });
    });
  }

  // People / departments / groups chooser. Returns a getter.
  async function inviteTargets(container, exclude = []) {
    const [{ data: pastoral }, { data: leads }, { data: groups }] = await Promise.all([
      supabase.rpc('is_pastoral_team'),
      supabase.from('department_memberships').select('department_id, department:departments ( id, name )')
        .eq('user_id', me).eq('status', 'approved').in('role', ['admin', 'secretary']),
      supabase.from('chat_group_members').select('group_id, group:chat_groups ( id, name )').eq('user_id', me),
    ]);
    let depts = (leads || []).map((l) => l.department).filter(Boolean);
    if (pastoral === true) {
      const { data } = await supabase.from('departments').select('id, name').order('name');
      depts = data || depts;
    }
    const grps = (groups || []).map((g) => g.group).filter(Boolean);
    const chosen = { people: [], departments: new Set(), groups: new Set() };
    const chip = (kind, item) => `<button type="button" data-chip="${kind}" data-id="${item.id}" class="px-2.5 py-1 rounded-full text-xs border border-slate-300 text-slate-600">${esc(item.name)}</button>`;
    container.innerHTML = `
      ${depts.length ? `<p class="text-xs font-semibold text-slate-500 mb-1">${esc(t('meet.inviteDepartments'))}</p><div class="flex flex-wrap gap-1.5 mb-2">${depts.map((d) => chip('dept', d)).join('')}</div>` : ''}
      ${grps.length ? `<p class="text-xs font-semibold text-slate-500 mb-1">${esc(t('meet.inviteGroups'))}</p><div class="flex flex-wrap gap-1.5 mb-2">${grps.map((g) => chip('group', g)).join('')}</div>` : ''}
      <p class="text-xs font-semibold text-slate-500 mb-1">${esc(t('meet.invitePeople'))} <span data-n></span></p>
      <div data-people></div>`;
    container.querySelectorAll('[data-chip]').forEach((b) => b.addEventListener('click', () => {
      const set = b.dataset.chip === 'dept' ? chosen.departments : chosen.groups;
      if (set.has(b.dataset.id)) set.delete(b.dataset.id); else set.add(b.dataset.id);
      const on = set.has(b.dataset.id);
      b.className = `px-2.5 py-1 rounded-full text-xs border ${on ? 'bg-indigo-600 border-indigo-600 text-white' : 'border-slate-300 text-slate-600'}`;
    }));
    personPicker(container.querySelector('[data-people]'), {
      multi: true,
      exclude,
      onPick: (ids) => { chosen.people = ids; container.querySelector('[data-n]').textContent = ids.length ? `(${ids.length})` : ''; },
    });
    return () => ({ people: chosen.people, departments: [...chosen.departments], groups: [...chosen.groups] });
  }

  async function showForm(preset = {}) {
    const start = new Date(Date.now() + 24 * 3600000);
    start.setMinutes(0, 0, 0);
    panel.innerHTML = `${subHeader(esc(t('meet.schedule')))}
      <div class="flex-1 overflow-y-auto p-4 space-y-3">
        <input type="text" data-title maxlength="120" placeholder="${esc(t('meet.title'))}" class="w-full border border-slate-300 rounded-xl px-3 py-2 text-sm" />
        <textarea data-desc rows="2" maxlength="2000" placeholder="${esc(t('meet.description'))}" class="w-full border border-slate-300 rounded-xl px-3 py-2 text-sm"></textarea>
        <div class="grid grid-cols-3 gap-2">
          <input type="date" data-d value="${localDateValue(start)}" class="col-span-3 sm:col-span-1 border border-slate-300 rounded-xl px-3 py-2 text-sm" />
          <input type="time" data-t value="${localTimeValue(start)}" class="border border-slate-300 rounded-xl px-3 py-2 text-sm" />
          <select data-dur class="border border-slate-300 rounded-xl px-2 py-2 text-sm">${[15, 30, 45, 60, 90, 120, 180].map((n) => `<option value="${n}" ${n === 60 ? 'selected' : ''}>${n} min</option>`).join('')}</select>
        </div>
        <div class="flex flex-wrap gap-2" data-kinds>
          ${[['online', `🎥 ${t('meet.video')}`], ['link', `🔗 ${t('meet.link')}`], ['in_person', `📍 ${t('meet.inPerson')}`]].map(([k, l], i) => `
            <label class="flex items-center gap-1.5 px-3 py-1.5 rounded-full border border-slate-300 text-sm"><input type="radio" name="kind" value="${k}" ${i === 0 ? 'checked' : ''} />${esc(l)}</label>`).join('')}
        </div>
        <input type="url" data-link placeholder="https://zoom.us/j/…" class="hidden w-full border border-slate-300 rounded-xl px-3 py-2 text-sm" />
        <input type="text" data-place maxlength="200" placeholder="${esc(t('meet.place'))}" class="hidden w-full border border-slate-300 rounded-xl px-3 py-2 text-sm" />
        <p data-video-hint class="text-[11px] text-slate-500">${esc(t('meet.videoHint'))}</p>
        <div class="pt-2 border-t border-slate-100" data-targets></div>
      </div>
      <div class="p-3 border-t border-slate-100">
        <button type="button" data-create class="w-full py-2.5 rounded-xl bg-indigo-600 text-white font-semibold">${esc(t('meet.sendInvites'))}</button>
        <p data-status class="text-sm text-rose-600 mt-1"></p>
      </div>`;
    panel.querySelector('[data-back]').addEventListener('click', onBack);
    const kindEls = [...panel.querySelectorAll('input[name="kind"]')];
    const sync = () => {
      const k = kindEls.find((x) => x.checked).value;
      panel.querySelector('[data-link]').classList.toggle('hidden', k !== 'link');
      panel.querySelector('[data-place]').classList.toggle('hidden', k !== 'in_person');
      panel.querySelector('[data-video-hint]').classList.toggle('hidden', k !== 'online');
    };
    kindEls.forEach((x) => x.addEventListener('change', sync));
    const pick = await inviteTargets(panel.querySelector('[data-targets]'), [me]);
    if (preset.groupId) panel.querySelector(`[data-chip="group"][data-id="${preset.groupId}"]`)?.click();

    panel.querySelector('[data-create]').addEventListener('click', async (e) => {
      const status = panel.querySelector('[data-status]');
      const title = panel.querySelector('[data-title]').value.trim();
      const d = panel.querySelector('[data-d]').value;
      const tm = panel.querySelector('[data-t]').value;
      const kind = kindEls.find((x) => x.checked).value;
      const link = panel.querySelector('[data-link]').value.trim();
      if (!title) { status.textContent = t('meet.needTitle'); return; }
      if (!d || !tm) { status.textContent = t('meet.needTime'); return; }
      if (kind === 'link' && !/^https:\/\//i.test(link)) { status.textContent = t('meet.needLink'); return; }
      const sel = pick();
      if (!sel.people.length && !sel.departments.length && !sel.groups.length) { status.textContent = t('meet.needInvitees'); return; }
      e.target.disabled = true;
      const { error } = await supabase.rpc('create_meeting', {
        p_title: title,
        p_description: panel.querySelector('[data-desc]').value,
        p_starts_at: new Date(`${d}T${tm}`).toISOString(),
        p_duration: Number(panel.querySelector('[data-dur]').value),
        p_kind: kind,
        p_link: link || null,
        p_place: panel.querySelector('[data-place]').value || null,
        p_people: sel.people,
        p_departments: sel.departments,
        p_groups: sel.groups,
      });
      if (error) { status.textContent = errorText(error); e.target.disabled = false; return; }
      onBack();
    });
  }

  return { render, showForm };
}
