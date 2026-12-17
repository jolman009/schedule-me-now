/**
 * Push alerts to phones and computers (Web Push).
 *
 * A browser that turns alerts on gives us a "subscription": an address at its push service
 * (Google, Apple or Mozilla) plus two keys. Each message is encrypted with those keys before it
 * leaves the server, so the push service delivers it without being able to read it.
 *
 * Off unless VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY are set. Sending never throws and never
 * holds a request up for long: a slow or failing push service only means that alert is missed
 * (it is still in the in-app inbox or on the Needs attention page).
 */
import webpush from 'web-push';
import { prisma } from './infra';
import { log } from './logging';

export type PushApp = 'admin' | 'worker';

export interface PushMessage {
  title: string;
  body: string;
  /** Page to open when the alert is tapped, within the app the device signed up from. */
  url: string;
  /** Alerts with the same tag replace each other instead of piling up. */
  tag?: string;
  kind?: string;
}

export interface PushTarget {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

/** Sends one encrypted message; resolves with the push service's status code. */
export type PushSender = (target: PushTarget, payload: string) => Promise<{ statusCode: number }>;

/** Longest a batch of alerts may hold up the request that caused it. */
const SEND_TIMEOUT_MS = 4000;
/** Keep undelivered alerts for a day: a shift alert older than that is no use. */
const TTL_SECONDS = 24 * 3600;
/** Push services accept about 4 KB; stay well under it. */
const MAX_BODY = 600;

let testSender: PushSender | null = null;
let configured: { publicKey: string; sender: PushSender } | null | undefined;

function setup() {
  if (configured !== undefined) return configured;
  const publicKey = process.env.VAPID_PUBLIC_KEY?.trim();
  const privateKey = process.env.VAPID_PRIVATE_KEY?.trim();
  if (!publicKey || !privateKey) return (configured = null);
  const subject = process.env.VAPID_SUBJECT?.trim() || process.env.APP_URL?.trim() || 'https://schedule-me-now.vercel.app';
  try {
    webpush.setVapidDetails(subject, publicKey, privateKey);
  } catch (e) {
    log.warn('push alerts off: VAPID keys rejected', { error: (e as Error).message.slice(0, 200) });
    return (configured = null);
  }
  const sender: PushSender = (target, payload) =>
    webpush.sendNotification(target, payload, { TTL: TTL_SECONDS, timeout: SEND_TIMEOUT_MS });
  return (configured = { publicKey, sender });
}

/** Tests: replace the real push service (null goes back to the real one). */
export function setPushSender(sender: PushSender | null) {
  testSender = sender;
}

/** The public key browsers need to subscribe, or null when push alerts are off. */
export function pushPublicKey(): string | null {
  if (testSender) return 'test-public-key';
  return setup()?.publicKey ?? null;
}

function sender(): PushSender | null {
  return testSender ?? setup()?.sender ?? null;
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Send one message to these subscriptions. Gone devices are removed. Never throws. Returns how many were removed. */
async function sendToSubscriptions(subs: { id: string; endpoint: string; p256dh: string; auth: string }[], msg: PushMessage): Promise<number> {
  const send = sender();
  if (!send || subs.length === 0) return 0;
  const payload = JSON.stringify({
    title: clip(msg.title, 120),
    body: clip(msg.body, MAX_BODY),
    url: msg.url,
    tag: msg.tag,
    kind: msg.kind,
  });
  const gone: string[] = [];
  const delivered: string[] = [];
  const attempts = subs.map(async (s) => {
    try {
      await send({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload);
      delivered.push(s.id);
    } catch (e) {
      const status = (e as { statusCode?: number }).statusCode;
      // 404/410: the device unsubscribed or the browser was reset. It will never accept alerts again.
      if (status === 404 || status === 410) {
        gone.push(s.id);
        log.info('push device removed: the push service no longer accepts it', { status, subscriptionId: s.id });
      } else log.warn('push alert not delivered', { status: status ?? 'error', subscriptionId: s.id });
    }
  });
  const timeout = new Promise<void>((resolve) => setTimeout(resolve, SEND_TIMEOUT_MS + 500).unref?.());
  await Promise.race([Promise.allSettled(attempts), timeout]);
  try {
    if (gone.length) await prisma.pushSubscription.deleteMany({ where: { id: { in: gone } } });
    if (delivered.length) await prisma.pushSubscription.updateMany({ where: { id: { in: delivered } }, data: { lastSentAt: new Date() } });
  } catch (e) {
    log.warn('push bookkeeping failed', { error: (e as Error).message.slice(0, 200) });
  }
  return gone.length;
}

/** Alert a worker's phones (Stratos app). Only call when their Notifications switch is on. */
export async function pushToWorker(organizationId: string, workerId: string, msg: PushMessage) {
  if (!sender()) return;
  try {
    const subs = await prisma.pushSubscription.findMany({
      where: { organizationId, app: 'worker', user: { workerId, organizationId } },
      select: { id: true, endpoint: true, p256dh: true, auth: true },
    });
    await sendToSubscriptions(subs, msg);
  } catch (e) {
    log.warn('push to worker failed', { error: (e as Error).message.slice(0, 200) });
  }
}

/** Alert every admin of this business on the devices where they turned alerts on. */
export async function pushToAdmins(organizationId: string, msg: PushMessage) {
  if (!sender()) return;
  try {
    const subs = await prisma.pushSubscription.findMany({
      where: { organizationId, app: 'admin', user: { organizationId, role: 'SUPERVISOR' } },
      select: { id: true, endpoint: true, p256dh: true, auth: true },
    });
    await sendToSubscriptions(subs, msg);
  } catch (e) {
    log.warn('push to admins failed', { error: (e as Error).message.slice(0, 200) });
  }
}

/** A test alert to one person's devices in one app (the "Send a test alert" button). Says how many devices it
 * tried and how many the push service rejected for good (those are removed). */
export async function pushToUser(userId: string, app: PushApp, msg: PushMessage) {
  const subs = await prisma.pushSubscription.findMany({
    where: { userId, app },
    select: { id: true, endpoint: true, p256dh: true, auth: true },
  });
  const removed = await sendToSubscriptions(subs, msg);
  return { devices: subs.length, removed };
}
