// Web Push subscribe/unsubscribe — works once the app is added to the
// home screen (Android: any recent Chrome; iOS: Safari 16.4+, but only
// once actually installed, not just opened in a tab). No app store
// involved; see supabase/functions/send-push for the sending side.
//
// This public key isn't a secret (it's meant to travel to every
// client) — it just has to match VAPID_PUBLIC_KEY on the send-push
// edge function. The private half lives only in the Supabase secret
// VAPID_PRIVATE_KEY (Edge Functions → Secrets), never in the code.
// Replaced in November 2026 (the first pair's private key was never
// stored); phones subscribed with the old key are moved to this one
// automatically by syncPushSubscription().
const VAPID_PUBLIC_KEY = 'BDqBcTiV-m22Mgw-P5P8ZgS-G6vDxh5x2gp4YPOLUmesGEFR7nfzdalwf0TvsRYXrNq0L5bW--m49de5BidDPaY';

function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = atob(base64);
  return Uint8Array.from([...rawData].map((c) => c.charCodeAt(0)));
}

// True when this browser subscription was made with the current key.
function usesCurrentKey(sub) {
  const key = sub?.options?.applicationServerKey;
  if (!key) return true; // browser doesn't expose it: assume fine
  const current = urlBase64ToUint8Array(VAPID_PUBLIC_KEY);
  const bytes = new Uint8Array(key);
  return bytes.length === current.length && bytes.every((b, i) => b === current[i]);
}

export function isPushSupported() {
  return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}

// iPhone/iPad Safari only allows notifications once the app was added to
// the Home Screen and opened from there.
export function isIosNotInstalled() {
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent)
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const standalone = window.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone === true;
  return ios && !standalone;
}

export async function getPushStatus() {
  if (!isPushSupported()) return 'unsupported';
  if (Notification.permission === 'denied') return 'denied';
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.getSubscription();
  return sub && usesCurrentKey(sub) ? 'subscribed' : 'unsubscribed';
}

async function subscribeAndSave(supabase, userId) {
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (sub && !usesCurrentKey(sub)) {
    await supabase.from('push_subscriptions').delete().eq('endpoint', sub.endpoint);
    await sub.unsubscribe();
    sub = null;
  }
  if (!sub) {
    sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY),
    });
  }

  const subJson = sub.toJSON();
  const { error } = await supabase.from('push_subscriptions').upsert({
    user_id: userId,
    endpoint: subJson.endpoint,
    p256dh: subJson.keys.p256dh,
    auth: subJson.keys.auth,
  }, { onConflict: 'endpoint' });
  if (error) throw error;
}

export async function enablePushNotifications(supabase, userId) {
  if (!isPushSupported()) throw new Error('unsupported');

  const permission = await Notification.requestPermission();
  if (permission !== 'granted') throw new Error('denied');

  await subscribeAndSave(supabase, userId);
}

// Called after sign-in. When this phone already allowed notifications,
// quietly make sure its subscription uses the current key and belongs
// to the person signed in now (a shared phone, or a new key). Never
// shows a permission prompt.
export async function syncPushSubscription(supabase, userId) {
  if (!isPushSupported() || Notification.permission !== 'granted' || !userId) return;
  try { await subscribeAndSave(supabase, userId); } catch { /* best effort */ }
}

export async function disablePushNotifications(supabase) {
  if (!('serviceWorker' in navigator)) return;
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.getSubscription();
  if (!sub) return;
  await supabase.from('push_subscriptions').delete().eq('endpoint', sub.endpoint);
  await sub.unsubscribe();
}
