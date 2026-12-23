// Sends Web Push notifications to a department's approved members, or
// to everyone (sql/078). Two request shapes:
//
//   Announcement-style (admin/secretary of the department, or global
//   reach): { department_id, title, body } or { global: true, title, body }
//   — title/body are sent as-is, caller supplies them.
//
//   Self-service: { kind: 'absence_report', dates: string[] } — any
//   signed-in member can trigger this one, but ONLY about their own
//   absence and ONLY to departments they're actually a member of; the
//   notification text and the recipient list are both derived
//   server-side from the caller's own identity, never from anything
//   the client sends, so this can't be used to push arbitrary text to
//   an arbitrary department the way the announcement path could.
//
//   Admin-triggered: { kind: 'disciplinary_letter', letter_id } — only
//   a Pastor Admin/Super Admin can trigger this, and only for a letter
//   that actually exists and is already 'sent' (sql/087's trigger has
//   already created the in-app notification by the time this runs —
//   this only adds the Web Push half, since a DB trigger can't call an
//   edge function directly). Title/body are derived server-side, never
//   client-supplied.
//
// Both paths re-derive the recipient list and re-check permission
// server-side — never trust a client-supplied user list — same
// pattern as every other sensitive action in this app.
//
// SaaS (many churches): the cron secret is checked against the Vault
// secret offering_cron_secret (check_cron_secret), the VAPID keys come
// from Vault (get_vapid_keys, saas 177), and a church-wide send only
// reaches the caller's own church.
//
// Deploy: Supabase Dashboard -> Edge Functions -> deploy this file as
// "send-push" (or `supabase functions deploy send-push --no-verify-jwt`).
// JWT verification must be OFF: the notifications trigger (sql/144,
// sql/171) calls it with only the x-cron-secret header; the user paths
// below check the caller's JWT themselves. Needs two
// secrets set manually — Dashboard -> Edge Functions -> send-push ->
// Secrets -> VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY (or, as set up in
// Nov 2026, the Vault secrets vapid_public_key/vapid_private_key, sql/172). Generate a pair
// with `npx web-push generate-vapid-keys`; the public half must also
// be pasted into js/pushNotifications.js (VAPID_PUBLIC_KEY) — it's not
// a secret, it just has to match on both sides.
// SUPABASE_URL/SUPABASE_SERVICE_ROLE_KEY are provided automatically.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import webpush from 'npm:web-push@3.6.7';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

const GLOBAL_REACH_ROLES = ['super_admin', 'pastor_admin', 'church_secretary'];

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
  });
}

// VAPID keys: the Vault secrets vapid_public_key/vapid_private_key (saas
// 177, the keys the app subscribes with), read with the service role.
// Function secrets only as a fallback, since an older pair may be set there.
let vapidCache = null;
async function getVapid(admin) {
  if (vapidCache) return vapidCache;
  const { data } = await admin.rpc('get_vapid_keys');
  const row = Array.isArray(data) ? data[0] : data;
  const pub = row?.public_key || Deno.env.get('VAPID_PUBLIC_KEY');
  const priv = row?.private_key || Deno.env.get('VAPID_PRIVATE_KEY');
  vapidCache = pub && priv ? { pub, priv } : null;
  return vapidCache;
}

async function sendToUsers(admin, userIds, title, body, url = './') {
  if (userIds.length === 0) return { sent: 0, failed: 0 };

  const { data: subs } = await admin
    .from('push_subscriptions')
    .select('id, endpoint, p256dh, auth')
    .in('user_id', userIds);

  const vapid = await getVapid(admin);
  if (!vapid) throw new Error('VAPID keys are not configured (function secrets or Vault, sql/172)');
  webpush.setVapidDetails('mailto:support@churchonpoint.com', vapid.pub, vapid.priv);

  const payload = JSON.stringify({ title, body: body ?? '', url });

  let sent = 0;
  let failed = 0;
  const staleIds = [];

  for (const sub of subs ?? []) {
    try {
      // High urgency: delivered right away even when the phone is locked
      // or in battery saving; kept for up to a day if the phone is off.
      await webpush.sendNotification(
        { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
        payload,
        { urgency: 'high', TTL: 86400 },
      );
      sent++;
    } catch (err) {
      failed++;
      // 404/410: the browser dropped this subscription (uninstalled,
      // permission revoked, etc.). 403: it was made with an older VAPID
      // key. Either way it can't be reached any more; the phone
      // re-subscribes on its next app open (syncPushSubscription).
      if (err?.statusCode === 404 || err?.statusCode === 410 || err?.statusCode === 403) staleIds.push(sub.id);
    }
  }

  if (staleIds.length > 0) await admin.from('push_subscriptions').delete().in('id', staleIds);

  return { sent, failed };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS_HEADERS });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

  try {
    // Cron path (sql/144_automatic_reminders.sql): the
    // notifications trigger asks for a Web Push for one stored reminder
    // row. Authenticated by the shared cron secret (the same one
    // send-notification-email checks), never a user JWT; the recipient
    // and the text come only from the stored row, nothing client-supplied.
    const cronHeader = req.headers.get('x-cron-secret') || '';
    let cronOk = false;
    if (cronHeader) {
      const probe = createClient(Deno.env.get('SUPABASE_URL'), Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'));
      const { data: ok } = await probe.rpc('check_cron_secret', { p_secret: cronHeader });
      cronOk = ok === true;
    }
    if (cronOk) {
      const body = await req.json();
      const { kind, notification_id } = body;
      // Setup check (no secrets returned): are the VAPID keys set, and
      // how many devices have phone notifications turned on.
      if (kind === 'health') {
        const healthAdmin = createClient(Deno.env.get('SUPABASE_URL'), Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'));
        const { count } = await healthAdmin.from('push_subscriptions').select('id', { count: 'exact', head: true });
        return json({ vapid: !!(await getVapid(healthAdmin)), devices: count ?? 0 });
      }
      // New private or group message (sql/175 triggers). Text and
      // recipients come only from the stored rows.
      if (kind === 'direct_message' || kind === 'group_message') {
        const msgAdmin = createClient(Deno.env.get('SUPABASE_URL'), Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'));
        const { message_id } = body;
        const table = kind === 'group_message' ? 'group_messages' : 'direct_messages';
        const { data: msg } = await msgAdmin.from(table).select('*').eq('id', message_id).maybeSingle();
        if (!msg) return json({ skipped: 'message not found' });
        const { data: sender } = await msgAdmin.from('profiles').select('full_name').eq('id', msg.sender_id).maybeSingle();
        const senderName = sender?.full_name || '?';
        const preview = (msg.body && msg.body.trim())
          ? msg.body.trim().slice(0, 140)
          : (msg.attachment_kind === 'image' ? '📷 Photo' : msg.attachment_kind === 'audio' ? '🎤 Message vocal / Voice message' : `📎 ${msg.attachment_name || 'Fichier / File'}`);
        let recipients = [];
        let title = '';
        let url = './?chat=1';
        if (kind === 'direct_message') {
          recipients = [msg.recipient_id];
          title = `💬 ${senderName}`;
          url = `./?chat=dm:${msg.sender_id}`;
        } else {
          const { data: group } = await msgAdmin.from('chat_groups').select('name').eq('id', msg.group_id).maybeSingle();
          const { data: members } = await msgAdmin.from('chat_group_members').select('user_id')
            .eq('group_id', msg.group_id).eq('muted', false).neq('user_id', msg.sender_id);
          recipients = (members ?? []).map((m) => m.user_id);
          title = `👥 ${group?.name || 'Groupe'} — ${senderName}`;
          url = `./?chat=group:${msg.group_id}`;
        }
        // Respect "turned off" for this kind (bell → settings).
        if (recipients.length) {
          const { data: off } = await msgAdmin.from('notification_preferences').select('user_id')
            .in('user_id', recipients).eq('notification_type', kind).eq('in_app', false);
          const offSet = new Set((off ?? []).map((o) => o.user_id));
          recipients = recipients.filter((id) => !offSet.has(id));
        }
        const { sent, failed } = await sendToUsers(msgAdmin, recipients, title, preview, url);
        return json({ sent, failed });
      }
      if (kind !== 'notification' || !notification_id) return json({ error: 'kind "notification" and notification_id are required' }, 400);
      const cronAdmin = createClient(
        Deno.env.get('SUPABASE_URL'),
        Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'),
      );
      const { data: notification } = await cronAdmin
        .from('notifications')
        .select('id, recipient_id, type, title, body, link, department:departments ( name )')
        .eq('id', notification_id)
        .maybeSingle();
      if (!notification) return json({ skipped: 'notification not found' });
      // saas 188: the alert names its department and opens the exact
      // place (stored link) when tapped.
      const deptName = notification.department?.name;
      const pushTitle = deptName && !notification.title.includes(deptName) ? `${deptName} · ${notification.title}` : notification.title;
      // Tapping opens the Live page for a "we're live" alert (sql/173),
      // otherwise the Notifications list.
      const openUrl = notification.link ? notification.link
        : notification.type === 'live_started' ? './live.html'
        : notification.type === 'message_request' ? './?chat=requests'
        : (notification.type === 'meeting_invite' || notification.type === 'meeting_starting') ? './?chat=meetings'
        : './?notifications=1';
      const { sent, failed } = await sendToUsers(cronAdmin, [notification.recipient_id], pushTitle, notification.body, openUrl);
      return json({ sent, failed });
    }

    const jwt = (req.headers.get('Authorization') ?? '').replace('Bearer ', '');
    if (!jwt) return json({ error: 'Missing authorization' }, 401);

    const admin = createClient(
      Deno.env.get('SUPABASE_URL'),
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'),
    );

    const { data: { user: caller }, error: callerError } = await admin.auth.getUser(jwt);
    if (callerError || !caller) return json({ error: 'Invalid session' }, 401);

    const requestBody = await req.json();

    if (requestBody.kind === 'absence_report') {
      const dates = Array.isArray(requestBody.dates) ? requestBody.dates : [];
      if (dates.length === 0) return json({ error: 'dates is required' }, 400);

      const [{ data: callerProfile }, { data: memberships }] = await Promise.all([
        admin.from('profiles').select('full_name').eq('id', caller.id).single(),
        admin.from('department_memberships').select('department_id').eq('user_id', caller.id).eq('status', 'approved'),
      ]);

      const title = 'Absence Reported';
      const dateList = dates.length <= 3 ? dates.join(', ') : `${dates.slice(0, 3).join(', ')} +${dates.length - 3} more`;
      const body = `${callerProfile?.full_name ?? 'A member'} won't be available: ${dateList}`;

      let totalSent = 0;
      let totalFailed = 0;
      for (const m of memberships ?? []) {
        const { data: deptMembers } = await admin
          .from('department_memberships')
          .select('user_id')
          .eq('department_id', m.department_id)
          .eq('status', 'approved')
          .neq('user_id', caller.id); // no need to notify yourself of your own report
        const { sent, failed } = await sendToUsers(admin, (deptMembers ?? []).map((r) => r.user_id), title, body);
        totalSent += sent;
        totalFailed += failed;
      }
      return json({ sent: totalSent, failed: totalFailed });
    }

    if (requestBody.kind === 'disciplinary_letter') {
      const letterId = requestBody.letter_id;
      if (!letterId) return json({ error: 'letter_id is required' }, 400);

      const { data: callerProfile } = await admin
        .from('profiles')
        .select('global_role, tenant_id')
        .eq('id', caller.id)
        .single();
      const isPastorOrSuperAdmin = callerProfile?.global_role === 'pastor_admin' || callerProfile?.global_role === 'super_admin';
      if (!isPastorOrSuperAdmin) return json({ error: 'Only a Pastor Admin can send this notification' }, 403);

      const { data: letter } = await admin
        .from('disciplinary_letters')
        .select('member_id, type, status, tenant_id')
        .eq('id', letterId)
        .single();
      if (!letter || letter.status !== 'sent' || letter.tenant_id !== callerProfile?.tenant_id) return json({ error: 'Letter not found or not sent' }, 404);

      const title = 'You have a new letter';
      const body = `You've been sent a ${letter.type} letter. Please review and sign it in the app.`;
      const { sent, failed } = await sendToUsers(admin, [letter.member_id], title, body);
      return json({ sent, failed });
    }

    const { department_id, global: isGlobal, title, body, kind } = requestBody;
    if (!title) return json({ error: 'title is required' }, 400);

    const { data: callerProfile } = await admin
      .from('profiles')
      .select('global_role, can_post_global_announcements')
      .eq('id', caller.id)
      .single();
    const hasGlobalReach = GLOBAL_REACH_ROLES.includes(callerProfile?.global_role) || !!callerProfile?.can_post_global_announcements;

    let targetUserIds = [];

    if (department_id) {
      // The department must belong to the caller's own church.
      const [{ data: dept }, { data: callerTenant }] = await Promise.all([
        admin.from('departments').select('tenant_id').eq('id', department_id).maybeSingle(),
        admin.from('profiles').select('tenant_id').eq('id', caller.id).single(),
      ]);
      if (!dept || !callerTenant?.tenant_id || dept.tenant_id !== callerTenant.tenant_id) return json({ error: 'Not allowed to notify this department' }, 403);
      const { data: callerMembership } = await admin
        .from('department_memberships')
        .select('role')
        .eq('department_id', department_id)
        .eq('user_id', caller.id)
        .eq('status', 'approved')
        .maybeSingle();
      const isDeptPoster = ['admin', 'secretary'].includes(callerMembership?.role);
      if (!isDeptPoster && !hasGlobalReach) return json({ error: 'Not allowed to notify this department' }, 403);

      const { data: members } = await admin
        .from('department_memberships')
        .select('user_id')
        .eq('department_id', department_id)
        .eq('status', 'approved');
      targetUserIds = (members ?? []).map((m) => m.user_id);

      const { data: deptInfo } = await admin.from('departments').select('id, key, name').eq('id', department_id).maybeSingle();

      // A posted schedule (saas 188) becomes a saved notification for each
      // member: it shows in their list with the department's name, and
      // its phone alert (sent by the notifications trigger) opens that
      // department's schedule on that day.
      if (kind === 'schedule' && deptInfo) {
        const date = /^\d{4}-\d{2}-\d{2}$/.test(requestBody.date ?? '') ? requestBody.date : null;
        const focus = /^[0-9a-f-]{36}$/i.test(requestBody.focus_id ?? '') ? requestBody.focus_id : null;
        const link = (deptInfo.key === 'choir' ? './?open=scheduling&dept=choir' : `./?open=dept-scheduling&dept=${deptInfo.key}`)
          + (date ? `&date=${date}` : '') + (focus ? `&focus=${focus}` : '');
        const rows = targetUserIds.filter((id) => id !== caller.id).map((id) => ({
          recipient_id: id, type: 'schedule_posted', title: `${deptInfo.name} · ${String(title).slice(0, 200)}`,
          body: body ? String(body).slice(0, 1000) : null, source_user_id: caller.id, department_id: deptInfo.id, link,
          tenant_id: callerTenant.tenant_id,
        }));
        if (rows.length === 0) return json({ sent: 0, failed: 0 });
        const { error: insertError } = await admin.from('notifications').insert(rows);
        if (!insertError) return json({ saved: rows.length });
        // Database not updated yet: fall back to a plain phone alert.
      }

      const deptUrl = deptInfo ? (deptInfo.key === 'choir' ? './?open=scheduling&dept=choir' : `./?open=dept-dashboard&dept=${deptInfo.key}`) : './';
      const deptTitle = deptInfo && !String(title).includes(deptInfo.name) ? `${deptInfo.name} · ${title}` : title;
      const { sent, failed } = await sendToUsers(admin, targetUserIds, deptTitle, body, deptUrl);
      return json({ sent, failed });
    } else if (isGlobal) {
      if (!hasGlobalReach) return json({ error: 'Not allowed to send a church-wide notification' }, 403);
      const { data: me } = await admin.from('profiles').select('tenant_id').eq('id', caller.id).single();
      if (!me?.tenant_id) return json({ error: 'No church' }, 403);
      const { data: everyone } = await admin.from('profiles').select('id').eq('tenant_id', me.tenant_id).is('removed_at', null);
      targetUserIds = (everyone ?? []).map((p) => p.id);
    } else {
      return json({ error: 'Specify department_id, global, or kind: "absence_report"' }, 400);
    }

    const { sent, failed } = await sendToUsers(admin, targetUserIds, title, body);
    return json({ sent, failed });
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : 'Unexpected error' }, 500);
  }
});
