/**
 * Phone and desktop alerts for this device (Web Push), for admins.
 *
 * The browser makes a "subscription" (an address at its push service plus two keys) after the
 * person allows alerts; we send it to the server, which then alerts this device about new
 * requests, call-outs and open shifts. The service worker (public/sw.js) shows them.
 */
import { api, ApiError } from './api';

const APP = 'admin';

export type PushState =
  | 'unsupported' // this browser can't do push alerts
  | 'ios-home-screen' // iPhone/iPad: only after "Add to Home Screen"
  | 'not-configured' // the server has no push keys yet
  | 'blocked' // the person (or browser) said no; only browser settings can change it
  | 'off'
  | 'on';

function isIos() {
  const ua = navigator.userAgent;
  // iPadOS reports itself as a Mac with a touch screen.
  return /iPad|iPhone|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
}

function isStandalone() {
  return window.matchMedia?.('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true;
}

export function pushSupported() {
  return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}

/** The service worker, if one is (or soon will be) running. Local development has none. */
async function registration(): Promise<ServiceWorkerRegistration | null> {
  if (!('serviceWorker' in navigator)) return null;
  const existing = await navigator.serviceWorker.getRegistration();
  if (existing) return existing;
  // Production registers it on load; wait briefly in case that hasn't happened yet.
  return Promise.race([navigator.serviceWorker.ready, new Promise<null>((r) => setTimeout(() => r(null), 3000))]);
}

/** The server's public key, as the bytes PushManager wants. */
function keyBytes(base64url: string) {
  const pad = '='.repeat((4 - (base64url.length % 4)) % 4);
  const raw = atob((base64url + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

async function serverKey(): Promise<string | null> {
  const { publicKey } = await api<{ publicKey: string | null }>('/push/key');
  return publicKey;
}

const save = (sub: PushSubscription) => api('/push/subscriptions', { method: 'POST', json: { app: APP, subscription: sub.toJSON() } });

/** What this device's alerts look like right now. */
export async function pushState(): Promise<PushState> {
  if (!pushSupported()) return isIos() && !isStandalone() ? 'ios-home-screen' : 'unsupported';
  if (!(await serverKey())) return 'not-configured';
  if (Notification.permission === 'denied') return 'blocked';
  const reg = await registration();
  if (!reg) return 'unsupported';
  const sub = await reg.pushManager.getSubscription();
  return sub && Notification.permission === 'granted' ? 'on' : 'off';
}

/** Ask for permission (must follow a click) and turn alerts on for this device. */
export async function turnOn(): Promise<PushState> {
  const key = await serverKey();
  if (!key) return 'not-configured';
  const permission = await Notification.requestPermission();
  if (permission === 'denied') return 'blocked';
  if (permission !== 'granted') return 'off'; // closed the prompt without choosing
  const reg = await registration();
  if (!reg) return 'unsupported';
  let sub = await reg.pushManager.getSubscription();
  // A subscription made with a different server key can't receive our alerts: replace it.
  const current = sub?.options.applicationServerKey;
  if (sub && current && btoa(String.fromCharCode(...new Uint8Array(current))) !== btoa(String.fromCharCode(...keyBytes(key)))) {
    await sub.unsubscribe();
    sub = null;
  }
  if (!sub) {
    try {
      sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) });
    } catch (e) {
      // e.g. a browser with push turned off (Brave's default) or no connection to its push service.
      throw new Error(
        `This browser couldn’t turn alerts on. Check that notifications aren’t switched off in its settings, then try again. (${(e as Error).message})`,
      );
    }
  }
  await save(sub);
  return 'on';
}

/** Stop alerts on this device: tell the server, then drop the browser's subscription. */
export async function turnOff(): Promise<void> {
  const reg = await registration();
  const sub = await reg?.pushManager.getSubscription();
  if (!sub) return;
  await api('/push/subscriptions', { method: 'DELETE', json: { endpoint: sub.endpoint } }).catch(() => {});
  await sub.unsubscribe().catch(() => {});
}

/** Signing out: this device should stop getting this person's alerts. Never waits long. */
export async function turnOffForSignOut(): Promise<void> {
  if (!pushSupported()) return;
  await Promise.race([turnOff().catch(() => {}), new Promise((r) => setTimeout(r, 3000))]);
}

/** Signed in with alerts already on: re-send the subscription so the server has it (cheap, safe to repeat). */
export async function resyncPush(): Promise<void> {
  if (!pushSupported() || Notification.permission !== 'granted') return;
  const reg = await navigator.serviceWorker.getRegistration();
  const sub = await reg?.pushManager.getSubscription();
  if (sub) await save(sub).catch(() => {});
}

/**
 * 'expired': the server has no working registration for this device (its push service rejected it, or
 * it was removed). The browser's copy is useless then, so it's dropped: "Turn on alerts" makes a fresh one.
 */
export async function sendTestAlert(): Promise<'sent' | 'expired'> {
  try {
    await api('/push/test', { method: 'POST', json: { app: APP } });
    return 'sent';
  } catch (e) {
    if (e instanceof ApiError && e.status === 409) {
      await turnOff();
      return 'expired';
    }
    throw e;
  }
}
