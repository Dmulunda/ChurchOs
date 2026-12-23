// Messages: private chats, message requests, private groups (sql/175),
// meetings (sql/176, js/components/meetingsPanel.js).
//
// One full-screen window, like WhatsApp:
//   * Chats: private conversations and groups, newest first, with unread
//     counts. "+ New chat" (search a person) and "+ New group".
//   * Requests: people asking to message me (Accept / Decline) and my
//     own pending requests.
//   * Announcements: department announcements (read-only, with "Seen by").
// A chat shows the messages, live (Supabase Realtime), with a composer
// for text, a photo or file (📎, up to 25 MB) and voice notes (🎤).
// Who may message whom is decided by the server (can_message_user):
// leaders write to anyone; others to people they already talk with, or
// after a message request was accepted. Groups: members only; group
// admins add/remove people, rename, make admins or delete the group;
// everyone can mute it or leave.
import { t, formatDate, appLocale } from '../i18n.js';
import { safeFileName } from '../utils/safeFileName.js';
import { confirmDialog } from './confirmDialog.js';
import { markSeen, attachSeenBy } from './seenBy.js';
import { createMeetingsPanel } from './meetingsPanel.js';

const BUCKET = 'chat-attachments';
const REACTIONS = ['👍', '❤️', '😂', '😮', '😢', '🙏']; // same list as sql/187
const MAX_BYTES = 25 * 1024 * 1024;
const MAX_VOICE_MS = 5 * 60 * 1000;

function esc(str) {
  const div = document.createElement('div');
  div.textContent = str == null ? '' : String(str);
  return div.innerHTML;
}
function initials(name) {
  return (name || '?').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('') || '?';
}
function timeShort(ts) {
  const d = new Date(ts);
  const now = new Date();
  try {
    if (d.toDateString() === now.toDateString()) return new Intl.DateTimeFormat(appLocale(), { timeStyle: 'short' }).format(d);
    return new Intl.DateTimeFormat(appLocale(), { day: 'numeric', month: 'short' }).format(d);
  } catch { return d.toLocaleString(); }
}
function timeFull(ts) {
  try { return new Intl.DateTimeFormat(appLocale(), { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(ts)); } catch { return ts; }
}
function previewOf(m) {
  if (m.deleted_at) return `🚫 ${t('chat.deletedShort')}`;
  if (m.body && m.body.trim()) return m.body.trim();
  if (m.attachment_kind === 'image') return `📷 ${t('chat.photo')}`;
  if (m.attachment_kind === 'audio') return `🎤 ${t('chat.voice')}`;
  if (m.attachment_kind === 'file') return `📎 ${m.attachment_name || t('chat.file')}`;
  return '';
}
function avatar(label, group = false) {
  return `<span class="shrink-0 w-10 h-10 rounded-full ${group ? 'bg-emerald-100 text-emerald-700' : 'bg-indigo-100 text-indigo-700'} flex items-center justify-center text-sm font-semibold">${group ? '👥' : esc(initials(label))}</span>`;
}

export function createChatHub({ supabase, currentUserId, onChange, openLegacyInbox }) {
  const me = currentUserId;
  const root = document.createElement('div');
  root.className = 'fixed inset-0 z-50 bg-black/40 flex items-stretch md:items-center justify-center';
  root.innerHTML = `
    <div class="relative bg-white w-full md:max-w-3xl md:h-[88vh] md:rounded-2xl shadow-2xl flex flex-col overflow-hidden" style="padding-top:env(safe-area-inset-top);padding-bottom:env(safe-area-inset-bottom)" data-panel></div>`;
  const panel = root.querySelector('[data-panel]');

  // On phones the keyboard covers the bottom of a full-screen layer, so
  // the chat is sized to the visible area above it (visualViewport).
  const vv = window.visualViewport;
  const fitViewport = () => {
    if (!vv || window.matchMedia('(min-width: 768px)').matches) { root.style.height = ''; root.style.top = ''; return; }
    root.style.top = `${vv.offsetTop}px`;
    root.style.height = `${vv.height}px`;
    root.style.bottom = 'auto';
  };

  let tab = 'chats';
  let current = null; // { type: 'dm'|'group', id, name }
  let replyTo = null; // { id, who, snippet } — message being answered
  let clears = new Map(); // 'dm:<id>' / 'group:<id>' → cleared_at (sql/186)
  async function loadClears() {
    const { data } = await supabase.from('chat_clears').select('conv_key, cleared_at').eq('user_id', me);
    clears = new Map((data || []).map((r) => [r.conv_key, r.cleared_at]));
  }
  const visibleAfter = (key, ts) => { const c = clears.get(key); return !c || ts > c; };
  let channel = null;
  let names = new Map(); // profile id -> full_name
  const urlCache = new Map();

  async function loadNames(ids) {
    const missing = [...new Set(ids)].filter((id) => id && !names.has(id));
    if (!missing.length) return;
    const { data } = await supabase.from('profiles').select('id, full_name').in('id', missing);
    (data || []).forEach((p) => names.set(p.id, p.full_name));
  }

  async function signedUrls(paths) {
    const need = [...new Set(paths.filter((p) => p && !urlCache.has(p)))];
    if (need.length) {
      const { data } = await supabase.storage.from(BUCKET).createSignedUrls(need, 3600);
      (data || []).forEach((r) => { if (r.signedUrl) urlCache.set(r.path, r.signedUrl); });
    }
  }

  function changed() { try { onChange?.(); } catch { /* badge refresh only */ } }

  // ---------------------------------------------------------------- list
  async function showList(nextTab = tab) {
    tab = nextTab;
    current = null;
    window.__copOpenChat = null;
    panel.innerHTML = `
      <div class="flex items-center justify-between px-4 py-3 border-b border-slate-100">
        <h2 class="text-lg font-bold text-slate-900">💬 ${esc(t('chat.title'))}</h2>
        <div class="flex items-center gap-2">
          ${openLegacyInbox ? `<button type="button" data-legacy class="text-xs px-2.5 py-1.5 rounded-lg border border-slate-200 text-slate-600" title="${esc(t('chat.departmentMessageHint'))}">📣 ${esc(t('chat.departmentMessage'))}</button>` : ''}
          <button type="button" data-close class="text-slate-400 hover:text-slate-600 text-2xl leading-none px-1" aria-label="${esc(t('pushPrompt.close'))}">×</button>
        </div>
      </div>
      <div class="flex gap-1 px-3 pt-2 overflow-x-auto" data-tabs>
        ${[['chats', t('chat.tabChats')], ['requests', t('chat.tabRequests')], ['meetings', t('meet.tab')], ['announcements', t('inbox.announcementsTab')]].map(([k, label]) => `
          <button type="button" data-tab="${k}" class="shrink-0 whitespace-nowrap px-3 py-1.5 rounded-full text-sm font-medium ${tab === k ? 'bg-indigo-600 text-white' : 'text-slate-600 hover:bg-slate-100'}">${esc(label)}<span data-count="${k}"></span></button>`).join('')}
      </div>
      <div class="flex-1 overflow-y-auto" data-body><p class="p-4 text-sm text-slate-500">${esc(t('common.loading'))}</p></div>`;
    panel.querySelector('[data-close]').addEventListener('click', close);
    panel.querySelector('[data-legacy]')?.addEventListener('click', () => { close(); openLegacyInbox(); });
    panel.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => showList(b.dataset.tab)));
    const body = panel.querySelector('[data-body]');
    refreshRequestCount();
    if (tab === 'chats') await renderChats(body);
    else if (tab === 'requests') await renderRequests(body);
    else if (tab === 'meetings') await meetings.render(body);
    else await renderAnnouncements(body);
  }

  async function refreshRequestCount() {
    const { count } = await supabase.from('message_requests').select('id', { count: 'exact', head: true })
      .eq('recipient_id', me).eq('status', 'pending');
    const el = panel.querySelector('[data-count="requests"]');
    if (el) el.innerHTML = count ? ` <span class="ml-1 inline-flex min-w-[18px] h-[18px] px-1 rounded-full bg-rose-500 text-white text-[11px] items-center justify-center">${count}</span>` : '';
  }

  async function renderChats(body) {
    await loadClears();
    const [{ data: dmsAll }, { data: memberships }] = await Promise.all([
      supabase.from('direct_messages')
        .select('id, sender_id, recipient_id, body, attachment_kind, attachment_name, created_at, read_at, deleted_at')
        .or(`sender_id.eq.${me},recipient_id.eq.${me}`)
        .order('created_at', { ascending: false }).limit(600),
      supabase.from('chat_group_members').select('group_id, last_read_at, muted, group:chat_groups ( id, name )').eq('user_id', me),
    ]);
    const convos = new Map();
    // A conversation you deleted disappears until someone writes again.
    const dms = (dmsAll || []).filter((m) => visibleAfter(`dm:${m.sender_id === me ? m.recipient_id : m.sender_id}`, m.created_at));
    dms.forEach((m) => {
      const other = m.sender_id === me ? m.recipient_id : m.sender_id;
      const key = `dm:${other}`;
      if (!convos.has(key)) convos.set(key, { type: 'dm', id: other, last: m, unread: 0 });
      if (m.recipient_id === me && !m.read_at) convos.get(key).unread += 1;
    });
    const groupIds = (memberships || []).map((g) => g.group_id);
    let groupMsgs = [];
    if (groupIds.length) {
      const { data } = await supabase.from('group_messages')
        .select('id, group_id, sender_id, body, attachment_kind, attachment_name, created_at, deleted_at')
        .in('group_id', groupIds).order('created_at', { ascending: false }).limit(800);
      groupMsgs = (data || []).filter((m) => visibleAfter(`group:${m.group_id}`, m.created_at));
    }
    (memberships || []).forEach((g) => {
      const msgs = groupMsgs.filter((m) => m.group_id === g.group_id);
      convos.set(`group:${g.group_id}`, {
        type: 'group', id: g.group_id, name: g.group?.name || '—', muted: g.muted,
        last: msgs[0] || null,
        sortAt: msgs[0]?.created_at || g.last_read_at,
        unread: msgs.filter((m) => m.sender_id !== me && m.created_at > g.last_read_at).length,
      });
    });
    await loadNames([...convos.values()].filter((c) => c.type === 'dm').map((c) => c.id)
      .concat(groupMsgs.map((m) => m.sender_id)));
    const list = [...convos.values()].sort((a, b) => String(b.sortAt || b.last?.created_at || '').localeCompare(String(a.sortAt || a.last?.created_at || '')));

    body.innerHTML = `
      <div class="flex gap-2 px-3 py-3">
        <button type="button" data-new-chat class="flex-1 py-2 rounded-xl bg-indigo-600 text-white text-sm font-semibold">+ ${esc(t('chat.newChat'))}</button>
        <button type="button" data-new-group class="flex-1 py-2 rounded-xl bg-emerald-600 text-white text-sm font-semibold">+ ${esc(t('chat.newGroup'))}</button>
      </div>
      ${list.length ? `<ul class="divide-y divide-slate-100">${list.map((c) => {
        const name = c.type === 'dm' ? (names.get(c.id) || '—') : c.name;
        const who = c.type === 'group' && c.last && c.last.sender_id !== me ? `${names.get(c.last.sender_id) || ''}: ` : (c.last?.sender_id === me ? `${t('chat.you')}: ` : '');
        return `<li><button type="button" data-open="${c.type}:${c.id}" class="w-full flex items-center gap-3 px-4 py-3 text-left hover:bg-slate-50">
          ${avatar(name, c.type === 'group')}
          <span class="flex-1 min-w-0">
            <span class="flex items-center justify-between gap-2">
              <span class="font-semibold text-slate-900 truncate">${esc(name)}${c.muted ? ' 🔕' : ''}</span>
              <span class="text-[11px] ${c.unread ? 'text-indigo-600 font-semibold' : 'text-slate-400'} whitespace-nowrap">${c.last ? esc(timeShort(c.last.created_at)) : ''}</span>
            </span>
            <span class="flex items-center justify-between gap-2">
              <span class="text-sm text-slate-500 truncate">${c.last ? esc(who + previewOf(c.last)) : `<i>${esc(t('chat.noMessagesYet'))}</i>`}</span>
              ${c.unread ? `<span class="min-w-[20px] h-5 px-1.5 rounded-full bg-indigo-600 text-white text-[11px] font-semibold flex items-center justify-center">${c.unread}</span>` : ''}
            </span>
          </span>
        </button></li>`;
      }).join('')}</ul>` : `<p class="px-4 py-8 text-center text-sm text-slate-500">${esc(t('chat.empty'))}</p>`}`;
    body.querySelector('[data-new-chat]').addEventListener('click', showNewChat);
    body.querySelector('[data-new-group]').addEventListener('click', showNewGroup);
    body.querySelectorAll('[data-open]').forEach((b) => b.addEventListener('click', () => {
      const [type, id] = b.dataset.open.split(':');
      openThread({ type, id });
    }));
  }

  async function renderRequests(body) {
    const { data } = await supabase.from('message_requests')
      .select('id, requester_id, recipient_id, note, status, created_at')
      .or(`requester_id.eq.${me},recipient_id.eq.${me}`)
      .order('created_at', { ascending: false });
    const incoming = (data || []).filter((r) => r.recipient_id === me && r.status === 'pending');
    const outgoing = (data || []).filter((r) => r.requester_id === me && r.status !== 'accepted');
    await loadNames((data || []).flatMap((r) => [r.requester_id, r.recipient_id]));
    const row = (r, mine) => {
      const other = mine ? r.recipient_id : r.requester_id;
      return `<li class="px-4 py-3 flex items-start gap-3">
        ${avatar(names.get(other))}
        <div class="flex-1 min-w-0">
          <p class="font-semibold text-slate-900">${esc(names.get(other) || '—')}</p>
          ${r.note ? `<p class="text-sm text-slate-600 mt-0.5">“${esc(r.note)}”</p>` : ''}
          <p class="text-[11px] text-slate-400 mt-0.5">${esc(timeFull(r.created_at))}${mine ? ` · ${esc(r.status === 'declined' ? t('chat.requestDeclined') : t('chat.requestWaiting'))}` : ''}</p>
          ${mine ? '' : `<div class="flex gap-2 mt-2">
            <button type="button" data-accept="${r.id}" data-other="${other}" class="px-3 py-1.5 rounded-lg bg-indigo-600 text-white text-sm font-semibold">${esc(t('chat.accept'))}</button>
            <button type="button" data-decline="${r.id}" class="px-3 py-1.5 rounded-lg border border-slate-300 text-sm">${esc(t('chat.decline'))}</button>
          </div>`}
        </div></li>`;
    };
    body.innerHTML = `
      <p class="px-4 pt-3 text-xs text-slate-500">${esc(t('chat.requestsIntro'))}</p>
      <h3 class="px-4 pt-3 text-xs font-bold uppercase tracking-wide text-slate-500">${esc(t('chat.requestsReceived'))}</h3>
      ${incoming.length ? `<ul class="divide-y divide-slate-100">${incoming.map((r) => row(r, false)).join('')}</ul>` : `<p class="px-4 py-2 text-sm text-slate-500">${esc(t('chat.noRequests'))}</p>`}
      ${outgoing.length ? `<h3 class="px-4 pt-4 text-xs font-bold uppercase tracking-wide text-slate-500">${esc(t('chat.requestsSent'))}</h3>
      <ul class="divide-y divide-slate-100">${outgoing.map((r) => row(r, true)).join('')}</ul>` : ''}`;
    body.querySelectorAll('[data-accept]').forEach((b) => b.addEventListener('click', async () => {
      b.disabled = true;
      const { error } = await supabase.rpc('respond_message_request', { p_request_id: b.dataset.accept, p_accept: true });
      if (error) { alert(error.message); b.disabled = false; return; }
      changed();
      openThread({ type: 'dm', id: b.dataset.other });
    }));
    body.querySelectorAll('[data-decline]').forEach((b) => b.addEventListener('click', async () => {
      b.disabled = true;
      await supabase.rpc('respond_message_request', { p_request_id: b.dataset.decline, p_accept: false });
      changed();
      showList('requests');
    }));
  }

  async function renderAnnouncements(body) {
    const { data, error } = await supabase.from('department_announcements')
      .select('id, title, body, created_at, department:departments!department_id ( name ), author:profiles!created_by ( full_name )')
      .order('created_at', { ascending: false }).limit(50);
    if (error) { body.innerHTML = `<p class="p-4 text-sm text-rose-600">${esc(error.message)}</p>`; return; }
    if (!data.length) { body.innerHTML = `<p class="p-4 text-sm text-slate-500">${esc(t('inbox.noAnnouncements'))}</p>`; return; }
    body.innerHTML = `<div class="p-3 space-y-3">${data.map((a) => `
      <div class="border border-slate-200 rounded-xl p-3" data-announcement-id="${a.id}">
        <div class="text-xs font-semibold text-slate-500">${esc(a.department?.name || '')} · ${esc(a.author?.full_name || '')}</div>
        <div class="font-medium text-slate-800 mt-1">${esc(a.title)}</div>
        ${a.body ? `<p class="text-sm text-slate-600 mt-1 whitespace-pre-wrap">${esc(a.body)}</p>` : ''}
        <div class="flex flex-wrap items-center gap-x-3 gap-y-1 mt-2" data-meta><span class="text-xs text-slate-400">${esc(formatDate(a.created_at))}</span></div>
      </div>`).join('')}</div>`;
    markSeen(supabase, 'announcement', data.map((a) => a.id));
    attachSeenBy(supabase, 'announcement', [...body.querySelectorAll('[data-announcement-id]')]
      .map((el) => ({ id: el.dataset.announcementId, el: el.querySelector('[data-meta]') })));
  }

  // ------------------------------------------------------- person picker
  function personPicker(container, { multi = false, exclude = [], onPick }) {
    container.innerHTML = `
      <input type="search" data-q placeholder="${esc(t('chat.searchPeople'))}" class="w-full border border-slate-300 rounded-xl px-3 py-2 text-sm" autocomplete="off" />
      <ul data-results class="mt-2 divide-y divide-slate-100 max-h-[50vh] overflow-y-auto"></ul>`;
    const q = container.querySelector('[data-q]');
    const results = container.querySelector('[data-results]');
    const chosen = new Set();
    let timer = null;
    async function search() {
      const term = q.value.trim();
      let query = supabase.from('profiles').select('id, full_name').is('removed_at', null).eq('is_silent', false)
        .neq('id', me).order('full_name').limit(40);
      if (term) query = query.ilike('full_name', `%${term.replace(/[%_]/g, '')}%`);
      const { data } = await query;
      const people = (data || []).filter((p) => !exclude.includes(p.id));
      results.innerHTML = people.length ? people.map((p) => `
        <li><button type="button" data-person="${p.id}" data-name="${esc(p.full_name)}" class="w-full flex items-center gap-3 px-2 py-2 text-left hover:bg-slate-50">
          ${avatar(p.full_name)}<span class="flex-1 text-sm text-slate-800">${esc(p.full_name)}</span>
          ${multi ? `<span data-check class="w-5 h-5 rounded border ${chosen.has(p.id) ? 'bg-emerald-600 border-emerald-600 text-white' : 'border-slate-300'} flex items-center justify-center text-xs">${chosen.has(p.id) ? '✓' : ''}</span>` : ''}
        </button></li>`).join('') : `<li class="px-2 py-3 text-sm text-slate-500">${esc(t('chat.nobodyFound'))}</li>`;
      results.querySelectorAll('[data-person]').forEach((b) => b.addEventListener('click', () => {
        const id = b.dataset.person;
        if (!multi) { onPick(id, b.dataset.name); return; }
        if (chosen.has(id)) chosen.delete(id); else chosen.add(id);
        names.set(id, b.dataset.name);
        const box = b.querySelector('[data-check]');
        box.className = `w-5 h-5 rounded border ${chosen.has(id) ? 'bg-emerald-600 border-emerald-600 text-white' : 'border-slate-300'} flex items-center justify-center text-xs`;
        box.textContent = chosen.has(id) ? '✓' : '';
        onPick([...chosen]);
      }));
    }
    q.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(search, 250); });
    search();
    setTimeout(() => q.focus(), 50);
    return { chosen };
  }

  function subHeader(title, back) {
    return `<div class="flex items-center gap-2 px-3 py-3 border-b border-slate-100">
      <button type="button" data-back class="text-indigo-600 text-xl px-2" aria-label="${esc(t('chat.back'))}">‹</button>
      <h2 class="flex-1 text-base font-bold text-slate-900 truncate">${title}</h2>
      ${back === 'close' ? '' : ''}
    </div>`;
  }

  function showNewChat() {
    panel.innerHTML = `${subHeader(esc(t('chat.newChat')))}<div class="p-4 flex-1 overflow-y-auto" data-picker></div>`;
    panel.querySelector('[data-back]').addEventListener('click', () => showList('chats'));
    personPicker(panel.querySelector('[data-picker]'), { onPick: (id, name) => { names.set(id, name); openThread({ type: 'dm', id }); } });
  }

  function showNewGroup() {
    panel.innerHTML = `${subHeader(esc(t('chat.newGroup')))}
      <div class="p-4 flex-1 overflow-y-auto space-y-3">
        <input type="text" data-name maxlength="80" placeholder="${esc(t('chat.groupName'))}" class="w-full border border-slate-300 rounded-xl px-3 py-2 text-sm" />
        <input type="text" data-desc maxlength="300" placeholder="${esc(t('chat.groupDescription'))}" class="w-full border border-slate-300 rounded-xl px-3 py-2 text-sm" />
        <p class="text-xs font-semibold text-slate-500">${esc(t('chat.addMembers'))} <span data-n></span></p>
        <div data-picker></div>
      </div>
      <div class="p-3 border-t border-slate-100">
        <button type="button" data-create class="w-full py-2.5 rounded-xl bg-emerald-600 text-white font-semibold">${esc(t('chat.createGroup'))}</button>
        <p data-status class="text-sm text-rose-600 mt-1"></p>
      </div>`;
    panel.querySelector('[data-back]').addEventListener('click', () => showList('chats'));
    let picked = [];
    personPicker(panel.querySelector('[data-picker]'), { multi: true, onPick: (ids) => { picked = ids; panel.querySelector('[data-n]').textContent = ids.length ? `(${ids.length})` : ''; } });
    panel.querySelector('[data-create]').addEventListener('click', async (e) => {
      const name = panel.querySelector('[data-name]').value.trim();
      const status = panel.querySelector('[data-status]');
      if (!name) { status.textContent = t('chat.groupNameNeeded'); return; }
      e.target.disabled = true;
      const { data: id, error } = await supabase.rpc('create_chat_group', { p_name: name, p_description: panel.querySelector('[data-desc]').value, p_member_ids: picked });
      if (error) { status.textContent = error.message; e.target.disabled = false; return; }
      openThread({ type: 'group', id });
    });
  }

  // -------------------------------------------------------------- thread
  async function openThread(target) {
    current = { ...target };
    window.__copOpenChat = `${target.type}:${target.id}`;
    let title = '';
    let subtitle = '';
    if (target.type === 'dm') {
      await loadNames([target.id]);
      title = names.get(target.id) || '—';
    } else {
      const { data: g } = await supabase.from('chat_groups').select('id, name, description').eq('id', target.id).maybeSingle();
      if (!g) { showList('chats'); return; }
      title = g.name;
      const { count } = await supabase.from('chat_group_members').select('user_id', { count: 'exact', head: true }).eq('group_id', target.id);
      subtitle = t('chat.membersCount', { n: count || 0 });
    }
    current.name = title;
    panel.innerHTML = `
      <div class="flex items-center gap-2 px-2 py-2 border-b border-slate-100">
        <button type="button" data-back class="text-indigo-600 text-2xl px-2" aria-label="${esc(t('chat.back'))}">‹</button>
        ${avatar(title, target.type === 'group')}
        <button type="button" data-info class="flex-1 min-w-0 text-left" ${target.type === 'group' ? '' : 'disabled'}>
          <p class="font-semibold text-slate-900 truncate">${esc(title)}</p>
          ${subtitle ? `<p class="text-xs text-slate-500">${esc(subtitle)} · ${esc(t('chat.tapForInfo'))}</p>` : ''}
        </button>
        <button type="button" data-clear-chat class="text-slate-400 hover:text-rose-600 text-lg leading-none px-2" title="${esc(t('chat.deleteConversation'))}" aria-label="${esc(t('chat.deleteConversation'))}">🗑</button>
        <button type="button" data-close class="text-slate-400 hover:text-slate-600 text-2xl leading-none px-2" aria-label="${esc(t('pushPrompt.close'))}">×</button>
      </div>
      <div data-gate></div>
      <div class="flex-1 overflow-y-auto px-3 py-3 bg-slate-50" data-msgs><p class="text-sm text-slate-500">${esc(t('common.loading'))}</p></div>
      <div data-composer></div>`;
    panel.querySelector('[data-back]').addEventListener('click', () => showList('chats'));
    panel.querySelector('[data-close]').addEventListener('click', close);
    panel.querySelector('[data-clear-chat]').addEventListener('click', () => askClearChat(target));
    if (target.type === 'group') panel.querySelector('[data-info]').addEventListener('click', () => showGroupInfo(target.id));

    await loadMessages();
    if (target.type === 'dm') await renderGate();
    else renderComposer();
  }

  async function renderGate() {
    const gate = panel.querySelector('[data-gate]');
    const { data: allowed } = await supabase.rpc('can_message_user', { p_target: current.id });
    if (allowed) { gate.innerHTML = ''; renderComposer(); return; }
    panel.querySelector('[data-composer]').innerHTML = '';
    const { data: reqs } = await supabase.from('message_requests').select('id, requester_id, status')
      .or(`and(requester_id.eq.${me},recipient_id.eq.${current.id}),and(requester_id.eq.${current.id},recipient_id.eq.${me})`);
    const theirs = (reqs || []).find((r) => r.requester_id === current.id && r.status === 'pending');
    const mine = (reqs || []).find((r) => r.requester_id === me);
    const box = 'mx-3 mt-3 p-3 rounded-xl border text-sm';
    if (theirs) {
      gate.innerHTML = `<div class="${box} border-indigo-200 bg-indigo-50">
        <p class="text-slate-700">${esc(t('chat.theyAsked', { name: current.name }))}</p>
        <div class="flex gap-2 mt-2"><button type="button" data-accept class="px-3 py-1.5 rounded-lg bg-indigo-600 text-white font-semibold">${esc(t('chat.accept'))}</button>
        <button type="button" data-decline class="px-3 py-1.5 rounded-lg border border-slate-300">${esc(t('chat.decline'))}</button></div></div>`;
      gate.querySelector('[data-accept]').addEventListener('click', async () => {
        await supabase.rpc('respond_message_request', { p_request_id: theirs.id, p_accept: true });
        changed(); renderGate();
      });
      gate.querySelector('[data-decline]').addEventListener('click', async () => {
        await supabase.rpc('respond_message_request', { p_request_id: theirs.id, p_accept: false });
        changed(); showList('requests');
      });
      return;
    }
    if (mine && mine.status === 'pending') {
      gate.innerHTML = `<div class="${box} border-amber-200 bg-amber-50 text-amber-800">⏳ ${esc(t('chat.requestPending', { name: current.name }))}</div>`;
      return;
    }
    gate.innerHTML = `<div class="${box} border-slate-200 bg-white">
      <p class="text-slate-700">${esc(t('chat.needRequest', { name: current.name }))}</p>
      ${mine?.status === 'declined' ? `<p class="text-xs text-slate-500 mt-1">${esc(t('chat.requestDeclinedBefore'))}</p>` : ''}
      <textarea data-note rows="2" maxlength="300" placeholder="${esc(t('chat.requestNote'))}" class="mt-2 w-full border border-slate-300 rounded-lg px-2 py-1.5"></textarea>
      <button type="button" data-send-request class="mt-2 px-3 py-1.5 rounded-lg bg-indigo-600 text-white font-semibold">${esc(t('chat.sendRequest'))}</button>
      <span data-status class="ml-2 text-xs text-rose-600"></span></div>`;
    gate.querySelector('[data-send-request]').addEventListener('click', async (e) => {
      e.target.disabled = true;
      const { data, error } = await supabase.rpc('request_to_message', { p_target: current.id, p_note: gate.querySelector('[data-note]').value });
      if (error) { gate.querySelector('[data-status]').textContent = error.message; e.target.disabled = false; return; }
      if (data === 'allowed' || data === 'accepted') { changed(); renderGate(); return; }
      renderGate();
    });
  }

  async function loadMessages() {
    const box = panel.querySelector('[data-msgs]');
    if (!box || !current) return;
    let msgs;
    if (current.type === 'dm') {
      const { data, error } = await supabase.from('direct_messages')
        .select('id, sender_id, recipient_id, body, attachment_path, attachment_name, attachment_kind, attachment_size, created_at, read_at, edited_at, deleted_at, reply_to_id')
        .or(`and(sender_id.eq.${me},recipient_id.eq.${current.id}),and(sender_id.eq.${current.id},recipient_id.eq.${me})`)
        .order('created_at', { ascending: false }).limit(300);
      if (error) { box.innerHTML = `<p class="text-sm text-rose-600">${esc(error.message)}</p>`; return; }
      msgs = (data || []).reverse();
      const unread = msgs.filter((m) => m.recipient_id === me && !m.read_at).map((m) => m.id);
      if (unread.length) {
        await supabase.from('direct_messages').update({ read_at: new Date().toISOString() }).in('id', unread);
        changed();
      }
    } else {
      const { data, error } = await supabase.from('group_messages')
        .select('id, sender_id, body, attachment_path, attachment_name, attachment_kind, attachment_size, created_at, edited_at, deleted_at, reply_to_id')
        .eq('group_id', current.id).order('created_at', { ascending: false }).limit(300);
      if (error) { box.innerHTML = `<p class="text-sm text-rose-600">${esc(error.message)}</p>`; return; }
      msgs = (data || []).reverse();
      await loadNames(msgs.map((m) => m.sender_id));
      await supabase.rpc('mark_group_read', { p_group: current.id });
      changed();
      if (current.amAdmin === undefined) {
        const { data: mine } = await supabase.from('chat_group_members').select('role').eq('group_id', current.id).eq('user_id', me).maybeSingle();
        current.amAdmin = mine?.role === 'admin';
      }
    }
    if (current.superAdmin === undefined) {
      const { data: sa } = await supabase.rpc('is_super_admin');
      current.superAdmin = sa === true;
    }
    await loadClears();
    const convKey = `${current.type === 'group' ? 'group' : 'dm'}:${current.id}`;
    msgs = msgs.filter((m) => visibleAfter(convKey, m.created_at));
    const byId = new Map(msgs.map((m) => [m.id, m]));
    // Emoji reactions (sql/187): message id → [{ user_id, emoji }]
    const reactions = new Map();
    const liveIds = msgs.filter((m) => !m.deleted_at).map((m) => m.id);
    if (liveIds.length) {
      const { data: rx } = await supabase.from('chat_reactions').select('message_id, user_id, emoji')
        .eq('kind', current.type === 'group' ? 'group' : 'dm').in('message_id', liveIds);
      (rx || []).forEach((r) => { if (!reactions.has(r.message_id)) reactions.set(r.message_id, []); reactions.get(r.message_id).push(r); });
      await loadNames((rx || []).map((r) => r.user_id));
    }
    current.reactions = reactions;
    await signedUrls(msgs.map((m) => m.attachment_path));
    if (!msgs.length) { box.innerHTML = `<p class="text-center text-sm text-slate-500 py-8">${esc(t('chat.sayHello'))}</p>`; return; }
    let lastDay = '';
    box.innerHTML = msgs.map((m) => {
      const mine = m.sender_id === me;
      const day = new Date(m.created_at).toDateString();
      const sep = day !== lastDay ? `<p class="text-center text-[11px] text-slate-400 my-2">${esc(formatDate(m.created_at))}</p>` : '';
      lastDay = day;
      const url = m.attachment_path ? urlCache.get(m.attachment_path) : null;
      let att = '';
      if (m.attachment_kind === 'image' && url) att = `<a href="${esc(url)}" target="_blank" rel="noopener"><img src="${esc(url)}" alt="" class="rounded-lg max-h-64 max-w-full mb-1" loading="lazy" /></a>`;
      else if (m.attachment_kind === 'audio' && url) att = `<audio controls preload="none" src="${esc(url)}" class="max-w-[240px] mb-1"></audio>`;
      else if (m.attachment_path) att = `<a href="${esc(url || '#')}" target="_blank" rel="noopener" class="flex items-center gap-2 px-2 py-1.5 rounded-lg ${mine ? 'bg-indigo-500' : 'bg-slate-100'} mb-1"><span>📎</span><span class="text-sm underline break-all">${esc(m.attachment_name || t('chat.file'))}</span></a>`;
      const canDelete = !m.deleted_at && (mine || current.superAdmin || (current.type === 'group' && current.amAdmin));
      const canEdit = !m.deleted_at && mine;
      const canReply = !m.deleted_at;
      const actions = (canEdit || canDelete || canReply) ? `<div class="flex flex-col gap-0.5 self-center opacity-50 group-hover:opacity-100">
          ${canReply ? `<button type="button" data-msg-react title="${esc(t('chat.react'))}" class="text-xs leading-none p-1 rounded hover:bg-slate-200">😊</button>` : ''}
          ${canReply ? `<button type="button" data-msg-reply title="${esc(t('chat.reply'))}" class="text-xs leading-none p-1 rounded hover:bg-slate-200">↩️</button>` : ''}
          ${canEdit ? `<button type="button" data-msg-edit title="${esc(t('chat.edit'))}" class="text-xs leading-none p-1 rounded hover:bg-slate-200">✏️</button>` : ''}
          ${canDelete ? `<button type="button" data-msg-del title="${esc(t('chat.delete'))}" class="text-xs leading-none p-1 rounded hover:bg-slate-200">🗑</button>` : ''}
        </div>` : '';
      let quote = '';
      if (m.reply_to_id && !m.deleted_at) {
        const o = byId.get(m.reply_to_id);
        const who = o ? (o.sender_id === me ? t('chat.you') : (names.get(o.sender_id) || current.name || '')) : '';
        const snip = o ? previewOf(o) : t('chat.originalMessage');
        quote = `<button type="button" data-jump="${esc(m.reply_to_id)}" class="block w-full text-left mb-1 px-2 py-1 rounded-lg border-l-4 ${mine ? 'bg-indigo-500/60 border-indigo-200 text-indigo-50' : 'bg-slate-100 border-emerald-500 text-slate-600'}">
          ${who ? `<span class="block text-[11px] font-semibold">${esc(who)}</span>` : ''}<span class="block text-xs truncate">${esc(snip)}</span></button>`;
      }
      const content = m.deleted_at
        ? `<p class="text-sm italic ${mine ? 'text-indigo-100' : 'text-slate-400'}">🚫 ${esc(t('chat.deletedMessage'))}</p>`
        : `${quote}${att}${m.body ? `<p class="text-sm whitespace-pre-wrap break-words">${esc(m.body)}</p>` : ''}`;
      return `${sep}<div class="group flex items-end gap-1 ${mine ? 'justify-end' : 'justify-start'} mb-1.5" data-msg="${m.id}">
        ${mine ? actions : ''}
        <div data-bubble class="max-w-[80%] rounded-2xl px-3 py-2 shadow-sm ${mine ? 'bg-indigo-600 text-white rounded-br-md' : 'bg-white text-slate-800 rounded-bl-md'}">
          ${current.type === 'group' && !mine ? `<p class="text-[11px] font-semibold text-emerald-700">${esc(names.get(m.sender_id) || '—')}</p>` : ''}
          <div data-react-picker class="hidden flex gap-1 mb-1.5 p-1 rounded-full ${mine ? 'bg-indigo-500' : 'bg-slate-100'}">
            ${REACTIONS.map((e) => `<button type="button" data-react="${e}" class="w-8 h-8 rounded-full text-lg leading-none hover:scale-125 transition-transform" aria-label="${e}">${e}</button>`).join('')}
          </div>
          ${content}
          ${reactionChips(m, mine)}
          <p class="text-[10px] ${mine ? 'text-indigo-200' : 'text-slate-400'} text-right mt-0.5">${m.edited_at && !m.deleted_at ? `${esc(t('chat.edited'))} · ` : ''}${esc(timeShort(m.created_at))}${mine && current.type === 'dm' && !m.deleted_at ? (m.read_at ? ' ✓✓' : ' ✓') : ''}</p>
        </div>
        ${mine ? '' : actions}</div>`;
    }).join('');
    wireMessageActions(box, msgs);
    box.scrollTop = box.scrollHeight;
  }

  // Delete a whole conversation at once (sql/186): hidden for you (a
  // private chat leaves your list until someone writes again), optionally
  // also removing your own messages from the other side.
  function askClearChat(target) {
    const isGroup = target.type === 'group';
    const sheet = document.createElement('div');
    sheet.className = 'absolute inset-0 z-10 bg-black/40 flex items-end sm:items-center justify-center p-3';
    sheet.innerHTML = `<div class="bg-white rounded-2xl w-full max-w-sm p-4 shadow-xl">
      <p class="font-semibold text-slate-900">${esc(t('chat.deleteConversationTitle', { name: current?.name || '' }))}</p>
      <p class="text-sm text-slate-500 mt-1">${esc(t(isGroup ? 'chat.deleteConversationGroupHint' : 'chat.deleteConversationHint'))}</p>
      <label class="flex items-start gap-2 mt-3 text-sm text-slate-700"><input type="checkbox" data-mine class="mt-0.5" />
        <span>${esc(t('chat.alsoDeleteMine'))}</span></label>
      <div class="flex gap-2 mt-4">
        <button type="button" data-no class="flex-1 py-2 rounded-xl border border-slate-300 text-sm">${esc(t('chat.cancel'))}</button>
        <button type="button" data-yes class="flex-1 py-2 rounded-xl bg-rose-600 text-white text-sm font-semibold">${esc(t('chat.deleteConversation'))}</button>
      </div>
      <p data-err class="text-xs text-rose-600 mt-2"></p></div>`;
    panel.appendChild(sheet);
    sheet.querySelector('[data-no]').addEventListener('click', () => sheet.remove());
    sheet.addEventListener('click', (e) => { if (e.target === sheet) sheet.remove(); });
    sheet.querySelector('[data-yes]').addEventListener('click', async (e) => {
      e.target.disabled = true;
      const { data: paths, error } = await supabase.rpc('clear_chat', {
        p_kind: isGroup ? 'group' : 'dm', p_id: target.id, p_delete_mine: sheet.querySelector('[data-mine]').checked,
      });
      if (error) { sheet.querySelector('[data-err]').textContent = error.message; e.target.disabled = false; return; }
      if (paths?.length) supabase.storage.from(BUCKET).remove(paths).catch(() => {});
      sheet.remove();
      changed();
      showList('chats');
    });
  }

  // Edit your own message / delete a message for everyone (sql/184).
  // Reactions under a message: one chip per emoji with its count; yours is
  // highlighted and tapping it removes it. The tooltip lists who reacted.
  function reactionChips(m, mine) {
    const list = current.reactions?.get(m.id) || [];
    if (!list.length || m.deleted_at) return '';
    const byEmoji = new Map();
    list.forEach((r) => { if (!byEmoji.has(r.emoji)) byEmoji.set(r.emoji, []); byEmoji.get(r.emoji).push(r.user_id); });
    return `<div class="flex flex-wrap gap-1 mt-1">${[...byEmoji.entries()].map(([emoji, users]) => {
      const minePick = users.includes(me);
      const who = users.map((u) => (u === me ? t('chat.you') : (names.get(u) || '—'))).join(', ');
      const cls = minePick
        ? (mine ? 'bg-white text-indigo-700 border-white' : 'bg-indigo-100 text-indigo-700 border-indigo-300')
        : (mine ? 'bg-indigo-500 text-white border-indigo-400' : 'bg-slate-100 text-slate-700 border-slate-200');
      return `<button type="button" data-react-chip="${emoji}" title="${esc(who)}" class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full border text-xs ${cls}">${emoji}${users.length > 1 ? `<span>${users.length}</span>` : ''}</button>`;
    }).join('')}</div>`;
  }

  async function toggleReaction(m, emoji) {
    const kind = current.type === 'group' ? 'group' : 'dm';
    const minePick = (current.reactions?.get(m.id) || []).find((r) => r.user_id === me);
    const { error } = minePick && minePick.emoji === emoji
      ? await supabase.from('chat_reactions').delete().eq('kind', kind).eq('message_id', m.id).eq('user_id', me)
      : await supabase.from('chat_reactions').upsert({ kind, message_id: m.id, user_id: me, emoji }, { onConflict: 'kind,message_id,user_id' });
    if (error) { window.alert(error.message); return; }
    loadMessages();
  }

  function wireMessageActions(box, msgs) {
    const kind = current.type === 'group' ? 'group' : 'dm';
    box.querySelectorAll('[data-jump]').forEach((q) => q.addEventListener('click', () => {
      const target = box.querySelector(`[data-msg="${q.dataset.jump}"] [data-bubble]`);
      if (!target) return;
      target.scrollIntoView({ behavior: 'smooth', block: 'center' });
      target.classList.add('ring-4', 'ring-amber-300');
      setTimeout(() => target.classList.remove('ring-4', 'ring-amber-300'), 1500);
    }));
    box.querySelectorAll('[data-msg]').forEach((row) => {
      const m = msgs.find((x) => String(x.id) === row.dataset.msg);
      if (!m) return;
      row.querySelector('[data-msg-react]')?.addEventListener('click', () => {
        box.querySelectorAll('[data-react-picker]').forEach((pk) => { if (!row.contains(pk)) pk.classList.add('hidden'); });
        row.querySelector('[data-react-picker]')?.classList.toggle('hidden');
      });
      row.querySelectorAll('[data-react]').forEach((b) => b.addEventListener('click', () => toggleReaction(m, b.dataset.react)));
      row.querySelectorAll('[data-react-chip]').forEach((b) => b.addEventListener('click', () => toggleReaction(m, b.dataset.reactChip)));
      row.querySelector('[data-msg-reply]')?.addEventListener('click', () => {
        replyTo = { id: m.id, who: m.sender_id === me ? t('chat.you') : (names.get(m.sender_id) || current.name || ''), snippet: previewOf(m) };
        showReplyBar();
      });
      row.querySelector('[data-msg-del]')?.addEventListener('click', async () => {
        if (!(await confirmDialog({ message: t('chat.confirmDeleteMessage'), danger: true }))) return;
        const { data: path, error } = await supabase.rpc('delete_chat_message', { p_kind: kind, p_id: m.id });
        if (error) { window.alert(error.message); return; }
        if (path) supabase.storage.from(BUCKET).remove([path]).catch(() => {});
        changed();
        loadMessages();
      });
      row.querySelector('[data-msg-edit]')?.addEventListener('click', () => {
        const bubble = row.querySelector('[data-bubble]');
        bubble.innerHTML = `
          <textarea rows="3" maxlength="4000" class="w-64 max-w-full rounded-lg px-2 py-1 text-sm text-slate-800">${esc(m.body || '')}</textarea>
          <div class="flex gap-2 justify-end mt-1">
            <button type="button" data-cancel class="text-xs text-indigo-100">${esc(t('chat.cancel'))}</button>
            <button type="button" data-save class="px-2 py-0.5 rounded bg-white text-indigo-700 text-xs font-semibold">${esc(t('chat.save'))}</button>
          </div>`;
        const ta = bubble.querySelector('textarea');
        ta.focus();
        bubble.querySelector('[data-cancel]').addEventListener('click', () => loadMessages());
        bubble.querySelector('[data-save]').addEventListener('click', async () => {
          const text = ta.value.trim();
          if (!text && !m.attachment_path) return;
          const { error } = await supabase.rpc('edit_chat_message', { p_kind: kind, p_id: m.id, p_body: text });
          if (error) { window.alert(error.message); return; }
          changed();
          loadMessages();
        });
      });
    });
  }

  // "Replying to …" strip above the message box.
  function showReplyBar() {
    const bar = panel.querySelector('[data-reply-bar]');
    if (!bar) return;
    if (!replyTo) { bar.innerHTML = ''; return; }
    bar.innerHTML = `<div class="flex items-center gap-2 px-2 py-1.5 mb-1 rounded-lg bg-indigo-50 border-l-4 border-indigo-500">
      <span class="flex-1 min-w-0"><span class="block text-[11px] font-semibold text-indigo-700">↩️ ${esc(t('chat.replyingTo', { name: replyTo.who }))}</span>
      <span class="block text-xs text-slate-600 truncate">${esc(replyTo.snippet)}</span></span>
      <button type="button" data-reply-cancel class="text-slate-500 px-1 text-lg leading-none" aria-label="${esc(t('chat.cancel'))}">×</button></div>`;
    bar.querySelector('[data-reply-cancel]').addEventListener('click', () => { replyTo = null; showReplyBar(); });
    panel.querySelector('[data-text]')?.focus();
  }

  function renderComposer() {
    replyTo = null;
    const wrap = panel.querySelector('[data-composer]');
    if (!wrap) return;
    wrap.innerHTML = `
      <div class="border-t border-slate-100 p-2 bg-white">
        <div data-reply-bar></div>
        <div data-attach-preview></div>
        <div data-recording class="hidden items-center gap-3 px-2 py-2">
          <span class="w-3 h-3 rounded-full bg-rose-500 animate-pulse"></span>
          <span data-rec-time class="text-sm font-mono text-slate-700">0:00</span>
          <span class="flex-1 text-sm text-slate-500">${esc(t('chat.recording'))}</span>
          <button type="button" data-rec-cancel class="px-3 py-1.5 rounded-lg border border-slate-300 text-sm">${esc(t('chat.cancel'))}</button>
          <button type="button" data-rec-send class="px-3 py-1.5 rounded-lg bg-indigo-600 text-white text-sm font-semibold">${esc(t('chat.send'))}</button>
        </div>
        <div data-normal class="flex items-end gap-1">
          <label class="shrink-0 w-10 h-10 rounded-full hover:bg-slate-100 flex items-center justify-center text-xl cursor-pointer" title="${esc(t('chat.attach'))}">📎
            <input type="file" data-file class="hidden" />
          </label>
          <!-- 16px text on phones: smaller makes iPhones zoom in on tap,
               which pushed the send button off the screen. min-w-0 keeps a
               long message wrapping inside the box instead of widening it. -->
          <textarea data-text rows="1" placeholder="${esc(t('chat.typeMessage'))}" class="flex-1 min-w-0 resize-none border border-slate-300 rounded-2xl px-3 py-2 text-base md:text-sm leading-snug max-h-32 overflow-y-auto"></textarea>
          <button type="button" data-mic class="shrink-0 w-10 h-10 rounded-full hover:bg-slate-100 flex items-center justify-center text-xl" title="${esc(t('chat.recordVoice'))}">🎤</button>
          <button type="button" data-send class="shrink-0 w-10 h-10 rounded-full bg-indigo-600 text-white flex items-center justify-center text-lg" title="${esc(t('chat.send'))}">➤</button>
        </div>
        <p data-status class="text-xs text-rose-600 px-2"></p>
      </div>`;
    const text = wrap.querySelector('[data-text]');
    const fileInput = wrap.querySelector('[data-file]');
    const preview = wrap.querySelector('[data-attach-preview]');
    const status = wrap.querySelector('[data-status]');
    let pendingFile = null;

    // Grows up to ~5 lines, then scrolls inside; the send button stays
    // beside it. While typing, the mic hides (WhatsApp-style) to give the
    // text more room.
    const micBtn = wrap.querySelector('[data-mic]');
    const canRecord = !!(window.MediaRecorder && navigator.mediaDevices?.getUserMedia);
    const fitText = () => {
      text.style.height = 'auto';
      text.style.height = `${Math.min(text.scrollHeight, 128)}px`;
      micBtn.classList.toggle('hidden', text.value.trim().length > 0 || !canRecord);
    };
    text.addEventListener('input', fitText);
    text.addEventListener('focus', () => setTimeout(() => wrap.scrollIntoView({ block: 'end' }), 250));
    text.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && window.matchMedia('(pointer: fine)').matches) { e.preventDefault(); send(); }
    });
    fileInput.addEventListener('change', () => {
      const f = fileInput.files?.[0];
      fileInput.value = '';
      if (!f) return;
      if (f.size > MAX_BYTES) { status.textContent = t('chat.tooBig'); return; }
      pendingFile = f;
      status.textContent = '';
      preview.innerHTML = `<div class="flex items-center gap-2 px-2 py-1.5 mb-1 rounded-lg bg-slate-100 text-sm">
        <span>${f.type.startsWith('image/') ? '📷' : '📎'}</span><span class="flex-1 truncate">${esc(f.name)}</span>
        <button type="button" data-remove class="text-slate-500 px-1">×</button></div>`;
      preview.querySelector('[data-remove]').addEventListener('click', () => { pendingFile = null; preview.innerHTML = ''; });
    });
    wrap.querySelector('[data-send]').addEventListener('click', send);

    async function upload(file, nameOverride) {
      const name = nameOverride || file.name || 'file';
      const path = `${me}/${Date.now()}-${safeFileName(name)}`;
      const { error } = await supabase.storage.from(BUCKET).upload(path, file, { contentType: file.type || 'application/octet-stream', upsert: false });
      if (error) throw error;
      const kind = (file.type || '').startsWith('image/') ? 'image' : (file.type || '').startsWith('audio/') ? 'audio' : 'file';
      return { attachment_path: path, attachment_name: name.slice(0, 200), attachment_kind: kind, attachment_size: file.size };
    }

    async function insert(row) {
      const table = current.type === 'dm' ? 'direct_messages' : 'group_messages';
      const base = current.type === 'dm'
        ? { sender_id: me, recipient_id: current.id }
        : { sender_id: me, group_id: current.id };
      if (replyTo) base.reply_to_id = replyTo.id;
      const { error } = await supabase.from(table).insert({ ...base, ...row });
      if (error) throw error;
      replyTo = null;
      showReplyBar();
    }

    let sending = false;
    async function send() {
      if (sending) return;
      const body = text.value.trim();
      if (!body && !pendingFile) return;
      sending = true;
      status.textContent = '';
      wrap.querySelector('[data-send]').disabled = true;
      try {
        let att = {};
        if (pendingFile) { status.className = 'text-xs text-slate-500 px-2'; status.textContent = t('chat.uploading'); att = await upload(pendingFile); }
        await insert({ body: body || null, ...att });
        text.value = ''; fitText();
        pendingFile = null; preview.innerHTML = '';
        status.textContent = '';
        await loadMessages();
      } catch (err) {
        status.className = 'text-xs text-rose-600 px-2';
        status.textContent = t('chat.sendFailed', { message: err.message || String(err) });
      } finally {
        sending = false;
        wrap.querySelector('[data-send]').disabled = false;
      }
    }

    // Voice notes (micBtn is declared above, with the text box)
    const normal = wrap.querySelector('[data-normal]');
    const recBar = wrap.querySelector('[data-recording]');
    const recTime = wrap.querySelector('[data-rec-time]');
    let recorder = null;
    let chunks = [];
    let stream = null;
    let started = 0;
    let tick = null;
    let cancelled = false;
    if (!window.MediaRecorder || !navigator.mediaDevices?.getUserMedia) micBtn.classList.add('hidden');

    function stopAll() {
      clearInterval(tick);
      stream?.getTracks().forEach((tr) => tr.stop());
      stream = null;
      recBar.classList.add('hidden'); recBar.classList.remove('flex');
      normal.classList.remove('hidden');
    }
    micBtn.addEventListener('click', async () => {
      status.textContent = '';
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      } catch {
        status.textContent = t('chat.micDenied');
        return;
      }
      const type = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/webm', 'audio/ogg'].find((m) => MediaRecorder.isTypeSupported?.(m)) || '';
      recorder = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
      chunks = [];
      cancelled = false;
      recorder.ondataavailable = (e) => { if (e.data?.size) chunks.push(e.data); };
      recorder.onstop = async () => {
        stopAll();
        if (cancelled || !chunks.length) return;
        const mime = recorder.mimeType || type || 'audio/webm';
        const ext = mime.includes('mp4') ? 'm4a' : mime.includes('ogg') ? 'ogg' : 'webm';
        const blob = new Blob(chunks, { type: mime.split(';')[0] });
        if (blob.size > MAX_BYTES) { status.textContent = t('chat.tooBig'); return; }
        status.className = 'text-xs text-slate-500 px-2';
        status.textContent = t('chat.uploading');
        try {
          const att = await upload(blob, `voice-${Date.now()}.${ext}`);
          att.attachment_kind = 'audio';
          att.attachment_name = t('chat.voice');
          await insert({ body: null, ...att });
          status.textContent = '';
          await loadMessages();
        } catch (err) {
          status.className = 'text-xs text-rose-600 px-2';
          status.textContent = t('chat.sendFailed', { message: err.message || String(err) });
        }
      };
      recorder.start();
      started = Date.now();
      normal.classList.add('hidden');
      recBar.classList.remove('hidden'); recBar.classList.add('flex');
      recTime.textContent = '0:00';
      tick = setInterval(() => {
        const s = Math.floor((Date.now() - started) / 1000);
        recTime.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
        if (Date.now() - started > MAX_VOICE_MS) recorder.stop();
      }, 250);
    });
    wrap.querySelector('[data-rec-cancel]').addEventListener('click', () => { cancelled = true; recorder?.state !== 'inactive' && recorder.stop(); });
    wrap.querySelector('[data-rec-send]').addEventListener('click', () => { cancelled = false; recorder?.state !== 'inactive' && recorder.stop(); });
  }

  // ---------------------------------------------------------- group info
  async function showGroupInfo(groupId) {
    window.__copOpenChat = `group:${groupId}`;
    const [{ data: g }, { data: members }] = await Promise.all([
      supabase.from('chat_groups').select('id, name, description, created_at').eq('id', groupId).maybeSingle(),
      supabase.from('chat_group_members').select('user_id, role, muted, joined_at').eq('group_id', groupId),
    ]);
    if (!g) { showList('chats'); return; }
    await loadNames((members || []).map((m) => m.user_id));
    const mine = (members || []).find((m) => m.user_id === me);
    const isAdmin = mine?.role === 'admin';
    const sorted = [...(members || [])].sort((a, b) => (a.role === b.role ? (names.get(a.user_id) || '').localeCompare(names.get(b.user_id) || '') : a.role === 'admin' ? -1 : 1));
    panel.innerHTML = `${subHeader(esc(t('chat.groupInfo')))}
      <div class="flex-1 overflow-y-auto p-4 space-y-4">
        <div class="text-center">
          <div class="mx-auto w-16 h-16 rounded-full bg-emerald-100 text-3xl flex items-center justify-center">👥</div>
          ${isAdmin ? `
            <input type="text" data-name maxlength="80" value="${esc(g.name)}" class="mt-3 w-full text-center font-bold border border-slate-200 rounded-xl px-3 py-2" />
            <input type="text" data-desc maxlength="300" value="${esc(g.description || '')}" placeholder="${esc(t('chat.groupDescription'))}" class="mt-2 w-full text-center text-sm border border-slate-200 rounded-xl px-3 py-2" />
            <button type="button" data-save class="mt-2 px-3 py-1.5 rounded-lg bg-indigo-600 text-white text-sm font-semibold">${esc(t('chat.save'))}</button>`
          : `<p class="mt-3 text-lg font-bold text-slate-900">${esc(g.name)}</p>${g.description ? `<p class="text-sm text-slate-600">${esc(g.description)}</p>` : ''}`}
        </div>
        <label class="flex items-center justify-between gap-3 p-3 rounded-xl bg-slate-50">
          <span class="text-sm text-slate-700">🔕 ${esc(t('chat.muteGroup'))}</span>
          <input type="checkbox" data-mute ${mine?.muted ? 'checked' : ''} class="w-5 h-5" />
        </label>
        <div>
          <div class="flex items-center justify-between">
            <h3 class="text-xs font-bold uppercase tracking-wide text-slate-500">${esc(t('chat.membersCount', { n: sorted.length }))}</h3>
            ${isAdmin ? `<button type="button" data-add class="text-sm font-semibold text-emerald-700">+ ${esc(t('chat.addMembers'))}</button>` : ''}
          </div>
          <div data-adder class="hidden mt-2 p-3 rounded-xl border border-emerald-200 bg-emerald-50/40"></div>
          <ul class="mt-2 divide-y divide-slate-100">${sorted.map((m) => `
            <li class="flex items-center gap-3 py-2">
              ${avatar(names.get(m.user_id))}
              <span class="flex-1 min-w-0">
                <span class="block text-sm text-slate-800 truncate">${esc(names.get(m.user_id) || '—')}${m.user_id === me ? ` (${esc(t('chat.you'))})` : ''}</span>
                ${m.role === 'admin' ? `<span class="text-[11px] font-semibold text-emerald-700">${esc(t('chat.groupAdmin'))}</span>` : ''}
              </span>
              ${isAdmin && m.user_id !== me ? `
                <button type="button" data-role="${m.user_id}" data-to="${m.role === 'admin' ? 'member' : 'admin'}" class="text-xs px-2 py-1 rounded border border-slate-200">${esc(m.role === 'admin' ? t('chat.removeAdmin') : t('chat.makeAdmin'))}</button>
                <button type="button" data-remove="${m.user_id}" class="text-xs px-2 py-1 rounded border border-rose-200 text-rose-700">${esc(t('chat.remove'))}</button>` : ''}
            </li>`).join('')}</ul>
        </div>
        <div class="space-y-2 pt-2 border-t border-slate-100">
          <button type="button" data-meet class="w-full py-2 rounded-xl border border-indigo-200 text-indigo-700 text-sm font-semibold">📅 ${esc(t('meet.scheduleForGroup'))}</button>
          <button type="button" data-leave class="w-full py-2 rounded-xl border border-rose-200 text-rose-700 text-sm font-semibold">${esc(t('chat.leaveGroup'))}</button>
          ${isAdmin ? `<button type="button" data-delete class="w-full py-2 rounded-xl bg-rose-600 text-white text-sm font-semibold">${esc(t('chat.deleteGroup'))}</button>` : ''}
        </div>
      </div>`;
    panel.querySelector('[data-back]').addEventListener('click', () => openThread({ type: 'group', id: groupId }));
    panel.querySelector('[data-meet]').addEventListener('click', () => meetings.showForm({ groupId }));
    panel.querySelector('[data-mute]').addEventListener('change', async (e) => {
      await supabase.rpc('set_group_muted', { p_group: groupId, p_muted: e.target.checked });
    });
    panel.querySelector('[data-save]')?.addEventListener('click', async () => {
      const name = panel.querySelector('[data-name]').value.trim();
      if (!name) return;
      const { error } = await supabase.from('chat_groups').update({ name, description: panel.querySelector('[data-desc]').value.trim() || null, updated_at: new Date().toISOString() }).eq('id', groupId);
      if (error) alert(error.message); else showGroupInfo(groupId);
    });
    panel.querySelectorAll('[data-role]').forEach((b) => b.addEventListener('click', async () => {
      const { error } = await supabase.from('chat_group_members').update({ role: b.dataset.to }).eq('group_id', groupId).eq('user_id', b.dataset.role);
      if (error) alert(error.message); else showGroupInfo(groupId);
    }));
    panel.querySelectorAll('[data-remove]').forEach((b) => b.addEventListener('click', async () => {
      if (!(await confirmDialog({ message: t('chat.confirmRemove', { name: names.get(b.dataset.remove) || '' }) }))) return;
      const { error } = await supabase.from('chat_group_members').delete().eq('group_id', groupId).eq('user_id', b.dataset.remove);
      if (error) alert(error.message); else showGroupInfo(groupId);
    }));
    panel.querySelector('[data-add]')?.addEventListener('click', () => {
      const adder = panel.querySelector('[data-adder]');
      adder.classList.toggle('hidden');
      if (adder.classList.contains('hidden')) return;
      let picked = [];
      adder.innerHTML = '<div data-picker></div><button type="button" data-confirm-add class="mt-2 w-full py-2 rounded-xl bg-emerald-600 text-white text-sm font-semibold"></button>';
      const btn = adder.querySelector('[data-confirm-add]');
      const label = () => { btn.textContent = `${t('chat.addMembers')}${picked.length ? ` (${picked.length})` : ''}`; };
      label();
      personPicker(adder.querySelector('[data-picker]'), { multi: true, exclude: sorted.map((m) => m.user_id), onPick: (ids) => { picked = ids; label(); } });
      btn.addEventListener('click', async () => {
        if (!picked.length) return;
        const { error } = await supabase.from('chat_group_members').insert(picked.map((id) => ({ group_id: groupId, user_id: id, role: 'member', added_by: me })));
        if (error) alert(error.message); else showGroupInfo(groupId);
      });
    });
    panel.querySelector('[data-leave]').addEventListener('click', async () => {
      if (!(await confirmDialog({ message: t('chat.confirmLeave') }))) return;
      const { error } = await supabase.from('chat_group_members').delete().eq('group_id', groupId).eq('user_id', me);
      if (error) alert(error.message); else { changed(); showList('chats'); }
    });
    panel.querySelector('[data-delete]')?.addEventListener('click', async () => {
      if (!(await confirmDialog({ message: t('chat.confirmDelete') }))) return;
      const { error } = await supabase.from('chat_groups').delete().eq('id', groupId);
      if (error) alert(error.message); else { changed(); showList('chats'); }
    });
  }

  // ------------------------------------------------------------ realtime
  function subscribe() {
    channel = supabase.channel(`chat-hub-${me}-${Date.now()}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'direct_messages', filter: `recipient_id=eq.${me}` }, (p) => {
        if (current?.type === 'dm' && p.new.sender_id === current.id) loadMessages();
        else if (!current && tab === 'chats') showList('chats');
      })
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'direct_messages', filter: `sender_id=eq.${me}` }, (p) => {
        if (current?.type === 'dm' && p.new.recipient_id === current.id && p.new.read_at) {
          const tick = panel.querySelector(`[data-msg="${p.new.id}"] p:last-child`);
          if (tick && !tick.textContent.includes('✓✓')) tick.textContent = tick.textContent.replace(/ ✓$/, ' ✓✓');
        }
      })
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'direct_messages', filter: `recipient_id=eq.${me}` }, (p) => {
        if (!p.new.edited_at && !p.new.deleted_at) return; // just "read" ticks
        if (current?.type === 'dm' && p.new.sender_id === current.id && !panel.querySelector('[data-msgs] textarea')) loadMessages();
        else if (!current && tab === 'chats') showList('chats');
      })
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'group_messages' }, (p) => {
        if (p.new.sender_id === me && !p.new.deleted_at) return;
        if (current?.type === 'group' && p.new.group_id === current.id && panel.querySelector('[data-msgs]') && !panel.querySelector('[data-msgs] textarea')) loadMessages();
        else if (!current && tab === 'chats') showList('chats');
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'chat_reactions' }, (p) => {
        const r = p.new && p.new.message_id ? p.new : p.old;
        if (!current || !r?.message_id || r.user_id === me) return;
        if (panel.querySelector(`[data-msg="${r.message_id}"]`) && !panel.querySelector('[data-msgs] textarea')) loadMessages();
      })
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'group_messages' }, (p) => {
        if (p.new.sender_id === me) return;
        if (current?.type === 'group' && p.new.group_id === current.id && panel.querySelector('[data-msgs]')) loadMessages();
        else if (!current && tab === 'chats') showList('chats');
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'message_requests', filter: `recipient_id=eq.${me}` }, () => {
        if (!current) { if (tab === 'requests') showList('requests'); else refreshRequestCount(); }
      })
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'message_requests', filter: `requester_id=eq.${me}` }, (p) => {
        if (current?.type === 'dm' && p.new.recipient_id === current.id) renderGate();
      })
      .subscribe();
  }

  const meetings = createMeetingsPanel({
    supabase, me, names, loadNames, personPicker, panel, subHeader,
    onBack: () => showList('meetings'),
  });

  function open(target) {
    document.body.appendChild(root);
    vv?.addEventListener('resize', fitViewport);
    vv?.addEventListener('scroll', fitViewport);
    fitViewport();
    subscribe();
    if (target === 'requests' || target === 'meetings') showList(target);
    else if (target?.type && target?.id) openThread(target);
    else showList('chats');
  }

  function close() {
    window.__copOpenChat = null;
    if (channel) supabase.removeChannel(channel);
    channel = null;
    vv?.removeEventListener('resize', fitViewport);
    vv?.removeEventListener('scroll', fitViewport);
    root.remove();
    changed();
  }
  root.addEventListener('click', (e) => { if (e.target === root) close(); });

  return { open, close };
}
