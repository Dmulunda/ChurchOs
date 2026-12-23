// Notification alerts while the app is open, and the phone-notification
// prompt.
//
//  * Pop-up: as soon as a notification is created for the signed-in
//    person (Supabase Realtime on public.notifications, sql/171; RLS
//    only lets each person receive their own rows), a card slides in at
//    the top of the screen with its title and text. Tapping it opens the
//    Notifications list. Types the person turned off in-app
//    (notification_preferences.in_app = false) don't pop up.
//  * Phone notifications (when the app is closed) come from Web Push
//    (js/pushNotifications.js, supabase/functions/send-push). If this
//    phone hasn't been asked yet, a small bar offers to turn them on
//    (the browser only allows asking after a tap). On iPhone, when the
//    app isn't installed yet, the bar explains Share → Add to Home Screen.
//    "Later" hides the bar for 7 days.
//  * Tapping a phone notification opens the app with ?notifications=1
//    (or messages an already-open app, see sw.js), which opens the list.
import { t } from '../i18n.js';
import { isPushSupported, isIosNotInstalled, enablePushNotifications, syncPushSubscription } from '../pushNotifications.js';

const LATER_KEY = 'cop-push-prompt-later';
const LATER_DAYS = 7;

let channel = null;
let channelClient = null;
let stack = null;

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function getStack() {
  if (stack && document.body.contains(stack)) return stack;
  stack = document.createElement('div');
  stack.setAttribute('aria-live', 'polite');
  stack.style.cssText = 'position:fixed;top:calc(env(safe-area-inset-top, 0px) + 12px);left:50%;transform:translateX(-50%);'
    + 'z-index:9999;display:flex;flex-direction:column;gap:8px;width:min(92vw,420px);pointer-events:none;';
  document.body.appendChild(stack);
  return stack;
}

function showPopup({ title, body }, onOpen) {
  const card = document.createElement('button');
  card.type = 'button';
  card.style.cssText = 'box-sizing:border-box;pointer-events:auto;text-align:left;display:flex;gap:12px;align-items:flex-start;width:100%;'
    + 'background:#fff;color:#0f172a;border:1px solid #e2e8f0;border-left:4px solid #4f46e5;border-radius:14px;'
    + 'padding:12px 14px;box-shadow:0 10px 30px rgba(15,23,42,.18);font:inherit;cursor:pointer;'
    + 'transform:translateY(-16px);opacity:0;transition:transform .25s ease,opacity .25s ease;';
  card.innerHTML = `
    <span aria-hidden="true" style="font-size:20px;line-height:1.2">🔔</span>
    <span style="flex:1;min-width:0">
      <span style="display:block;font-weight:600;font-size:14px;line-height:1.3">${escapeHtml(title)}</span>
      ${body ? `<span style="display:block;font-size:13px;color:#475569;margin-top:2px;line-height:1.35;overflow:hidden;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical">${escapeHtml(body)}</span>` : ''}
    </span>
    <span data-close aria-label="${escapeHtml(t('pushPrompt.close'))}" style="color:#94a3b8;font-size:18px;line-height:1;padding:0 2px">×</span>`;
  const remove = () => {
    card.style.opacity = '0';
    card.style.transform = 'translateY(-16px)';
    setTimeout(() => card.remove(), 260);
  };
  card.addEventListener('click', (e) => {
    remove();
    if (!e.target.closest('[data-close]')) onOpen?.();
  });
  getStack().appendChild(card);
  requestAnimationFrame(() => { card.style.opacity = '1'; card.style.transform = 'translateY(0)'; });
  setTimeout(remove, 9000);
  try { navigator.vibrate?.(120); } catch { /* not allowed */ }
}

function laterActive() {
  const at = Number(localStorage.getItem(LATER_KEY) || 0);
  return at && Date.now() - at < LATER_DAYS * 86400000;
}

function showPushPrompt({ supabase, userId }) {
  if (document.getElementById('push-prompt-bar') || laterActive()) return;
  const iosHint = isIosNotInstalled();
  if (!iosHint && (!isPushSupported() || Notification.permission !== 'default')) return;

  const bar = document.createElement('div');
  bar.id = 'push-prompt-bar';
  bar.style.cssText = 'position:fixed;left:50%;transform:translateX(-50%);bottom:calc(env(safe-area-inset-bottom, 0px) + 76px);'
    + 'box-sizing:border-box;z-index:9998;width:min(94vw,460px);background:#1e1b4b;color:#fff;border-radius:14px;padding:12px 14px;'
    + 'box-shadow:0 10px 30px rgba(15,23,42,.3);display:flex;gap:10px;align-items:center;font-size:14px;';
  bar.innerHTML = `
    <span aria-hidden="true" style="font-size:20px">🔔</span>
    <span style="flex:1;line-height:1.35">${escapeHtml(iosHint ? t('pushPrompt.iosHint') : t('pushPrompt.text'))}</span>
    ${iosHint ? '' : `<button type="button" data-enable style="background:#6366f1;color:#fff;border:0;border-radius:10px;padding:8px 12px;font-weight:600;white-space:nowrap">${escapeHtml(t('pushPrompt.enable'))}</button>`}
    <button type="button" data-later style="background:transparent;color:#c7d2fe;border:0;padding:8px 4px;white-space:nowrap">${escapeHtml(t('pushPrompt.later'))}</button>`;
  bar.querySelector('[data-later]').addEventListener('click', () => {
    localStorage.setItem(LATER_KEY, String(Date.now()));
    bar.remove();
  });
  bar.querySelector('[data-enable]')?.addEventListener('click', async (e) => {
    e.target.disabled = true;
    try {
      await enablePushNotifications(supabase, userId);
      bar.querySelector('span:nth-child(2)').textContent = t('pushPrompt.done');
      bar.querySelector('[data-enable]')?.remove();
      setTimeout(() => bar.remove(), 2500);
    } catch (err) {
      bar.querySelector('span:nth-child(2)').textContent = err.message === 'denied' ? t('pushPrompt.denied') : t('pushPrompt.failed');
      bar.querySelector('[data-enable]')?.remove();
    }
  });
  document.body.appendChild(bar);
}

export function stopNotificationAlerts() {
  if (channel && channelClient) channelClient.removeChannel(channel);
  channel = null;
  channelClient = null;
  document.getElementById('push-prompt-bar')?.remove();
}

// Call after sign-in with the real (not view-as) client and user.
// onNew: refresh the bell badge. onOpen: open the Notifications list.
export async function initNotificationAlerts({ supabase, userId, onNew, onOpen, onMessage, onOpenChat }) {
  stopNotificationAlerts();
  if (!userId) return;

  // Opened from a tapped phone notification.
  const params = new URLSearchParams(location.search);
  if (params.has('notifications')) {
    params.delete('notifications');
    const qs = params.toString();
    history.replaceState(null, '', location.pathname + (qs ? `?${qs}` : '') + location.hash);
    setTimeout(() => onOpen?.(), 400);
  }

  // Opened from a tapped message notification: ?chat=1 | requests |
  // dm:<person id> | group:<group id> (supabase/functions/send-push).
  if (params.has('chat')) {
    const target = parseChatTarget(params.get('chat'));
    params.delete('chat');
    const qs = params.toString();
    history.replaceState(null, '', location.pathname + (qs ? `?${qs}` : '') + location.hash);
    setTimeout(() => onOpenChat?.(target), 400);
  }
  window.__copOpenChatHandler = onOpenChat;

  syncPushSubscription(supabase, userId);
  setTimeout(() => showPushPrompt({ supabase, userId }), 4000);

  const { data: muted } = await supabase.from('notification_preferences')
    .select('notification_type').eq('user_id', userId).eq('in_app', false);
  const mutedTypes = new Set((muted || []).map((m) => m.notification_type));

  channelClient = supabase;
  channel = supabase.channel(`notifications-${userId}`)
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'notifications', filter: `recipient_id=eq.${userId}` }, (payload) => {
      const row = payload.new || {};
      onNew?.();
      if (mutedTypes.has(row.type)) return;
      // "We're live" (sql/173): tapping goes to the Live page.
      const openFor = row.type === 'live_started' ? () => { location.href = 'live.html'; }
        : row.type === 'message_request' ? () => onOpenChat?.('requests')
        : (row.type === 'meeting_invite' || row.type === 'meeting_starting') ? () => onOpenChat?.('meetings') : onOpen;
      showPopup(row, openFor);
    })
    // New private / group messages (sql/175): pop-up unless that chat is
    // already open on screen; tapping opens the chat.
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'direct_messages', filter: `recipient_id=eq.${userId}` }, async (payload) => {
      const m = payload.new || {};
      onMessage?.();
      if (window.__copOpenChat === `dm:${m.sender_id}` || mutedTypes.has('direct_message')) return;
      const { data: p } = await supabase.from('profiles').select('full_name').eq('id', m.sender_id).maybeSingle();
      showPopup({ title: `💬 ${p?.full_name || ''}`, body: messagePreview(m) }, () => onOpenChat?.({ type: 'dm', id: m.sender_id }));
    })
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'group_messages' }, async (payload) => {
      const m = payload.new || {};
      if (m.sender_id === userId) return;
      onMessage?.();
      if (window.__copOpenChat === `group:${m.group_id}` || mutedTypes.has('group_message')) return;
      const [{ data: membership }, { data: g }, { data: p }] = await Promise.all([
        supabase.from('chat_group_members').select('muted').eq('group_id', m.group_id).eq('user_id', userId).maybeSingle(),
        supabase.from('chat_groups').select('name').eq('id', m.group_id).maybeSingle(),
        supabase.from('profiles').select('full_name').eq('id', m.sender_id).maybeSingle(),
      ]);
      if (!membership || membership.muted) return;
      showPopup({ title: `👥 ${g?.name || ''} — ${p?.full_name || ''}`, body: messagePreview(m) }, () => onOpenChat?.({ type: 'group', id: m.group_id }));
    })
    .subscribe();
}

function messagePreview(m) {
  if (m.body && String(m.body).trim()) return String(m.body).trim();
  if (m.attachment_kind === 'image') return `📷 ${t('chat.photo')}`;
  if (m.attachment_kind === 'audio') return `🎤 ${t('chat.voice')}`;
  return `📎 ${m.attachment_name || t('chat.file')}`;
}

export function parseChatTarget(value) {
  if (!value || value === '1') return null;
  if (value === 'requests' || value === 'meetings') return value;
  const [type, id] = String(value).split(':');
  return (type === 'dm' || type === 'group') && id ? { type, id } : null;
}

// The service worker tells an already-open app that a phone
// notification was tapped.
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.addEventListener('message', (event) => {
    if (event.data?.type === 'open-notifications') window.dispatchEvent(new CustomEvent('cop:open-notifications'));
    if (event.data?.type === 'open-link') window.dispatchEvent(new CustomEvent('cop:open-link', { detail: event.data.url }));
    if (event.data?.type === 'open-chat') window.__copOpenChatHandler?.(parseChatTarget(event.data.chat));
  });
}
