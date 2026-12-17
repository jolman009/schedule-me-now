import { fmtRange } from '@shift/core';
import { config, prisma } from './infra';
import type { Org } from './schedule';
import { log } from './logging';
import { pushToAdmins, pushToWorker } from './push';

/**
 * STUBBED notifications: every message is stored in the Notification table (per
 * business) and printed to the console. Swap `deliver()` for a real provider when
 * ready — nothing else needs to change. (Sign-in emails — verification, invites,
 * password resets — are sent by Supabase Auth, not here.)
 */
export type NotificationKind = 'ASSIGNED' | 'CHANGED' | 'OPEN' | 'CALLOUT' | 'UNASSIGNED' | 'TIME_OFF';

interface Recipient {
  /** The worker's id: when given, the message also lands in their worker-app inbox. */
  id?: string;
  name: string;
  email?: string | null;
  phone?: string | null;
}

interface ShiftLike {
  id: string;
  name: string;
  startUtc: Date;
  endUtc: Date;
}

async function deliver(
  org: Org,
  channel: 'EMAIL' | 'SMS',
  recipient: string,
  subject: string,
  body: string,
  kind: NotificationKind,
  shiftId?: string,
) {
  await prisma.notification.create({
    data: { organizationId: org.organizationId, channel, recipient, subject, body, kind, shiftId },
  });
  if (config.notifyQuiet) return;
  if (process.env.NODE_ENV === 'production') {
    // Live logs get ids only: the recipient and message can hold names and phone numbers.
    log.info('notification saved', { orgId: org.organizationId, channel, kind, shiftId });
  } else {
    console.log(`[notify:${channel}] → ${recipient}: ${subject} — ${body}`);
  }
}

export async function notifyWorker(org: Org, kind: NotificationKind, to: Recipient, shift: ShiftLike, extra = '') {
  const when = fmtRange(shift.startUtc, shift.endUtc, org.tz);
  const subjects: Record<NotificationKind, string> = {
    ASSIGNED: 'You have been scheduled',
    CHANGED: 'Your shift changed',
    OPEN: 'Open shift available',
    CALLOUT: 'Call-out recorded',
    UNASSIGNED: 'You were removed from a shift',
    TIME_OFF: 'Time off update',
  };
  const subject = subjects[kind];
  const body = `${to.name}: ${shift.name}, ${when}.${extra ? ' ' + extra : ''}`;
  if (to.email) await deliver(org, 'EMAIL', to.email, subject, body, kind, shift.id);
  if (to.phone) await deliver(org, 'SMS', to.phone, subject, body, kind, shift.id);
  if (to.id) await addAlert(org, to.id, { kind, title: subject, body: `${shift.name}, ${when}.${extra ? ' ' + extra : ''}`, shiftId: shift.id });
}

export type AlertKind =
  | NotificationKind
  | 'TIME_OFF_APPROVED'
  | 'TIME_OFF_DENIED'
  | 'PICKUP_DENIED'
  | 'SWAP_REQUEST'
  | 'SWAP_DECLINED'
  | 'SWAP_ACCEPTED'
  | 'SWAP_DENIED'
  | 'SWAP_CANCELLED'
  | 'PUNCH_FIXED'
  | 'PUNCH_ADDED'
  | 'PUNCH_REMOVED';

/**
 * Put a message in a worker's in-app inbox (the worker app's Alerts screen). If the worker
 * turned the app's Notifications switch off, it's still kept, but arrives already read.
 */
export async function addAlert(
  org: Pick<Org, 'organizationId'>,
  workerId: string,
  alert: { kind: AlertKind; title: string; body: string; shiftId?: string; timeOffId?: string; punchId?: string },
) {
  const worker = await prisma.worker.findFirst({
    where: { id: workerId, organizationId: org.organizationId },
    select: { appAlertsEnabled: true },
  });
  if (!worker) return;
  const created = await prisma.alert.create({
    data: { organizationId: org.organizationId, workerId, ...alert, readAt: worker.appAlertsEnabled ? null : new Date() },
  });
  // Also to the worker's phones, unless they turned Notifications off.
  if (worker.appAlertsEnabled) {
    await pushToWorker(org.organizationId, workerId, {
      title: alert.title,
      body: alert.body,
      url: '/?screen=alerts',
      tag: `alert-${created.id}`,
      kind: alert.kind,
    });
  }
}

/** Where a tapped admin alert opens on the admin site. */
function adminPage(kind: string): string {
  if (kind === 'TIME_OFF') return '/time-off';
  // Pickup (OPEN) and swap (CHANGED) requests wait on the Shift requests page.
  if (kind === 'OPEN' || kind === 'CHANGED') return '/shift-requests';
  return '/attention';
}

/** Email this business's admins (stubbed like every other message). */
export async function notifyAdmins(org: Org, subject: string, body: string, kind: string) {
  const admins = await prisma.user.findMany({ where: { organizationId: org.organizationId, role: 'SUPERVISOR' } });
  for (const a of admins) await deliver(org, 'EMAIL', a.email, subject, body, kind as NotificationKind);
  await pushToAdmins(org.organizationId, { title: subject, body, url: adminPage(kind), kind });
}

/** Tell this business's admins a shift is open (unfilled). */
export async function notifyOpenShift(org: Org, shift: ShiftLike, reason: string) {
  // A shift that has already ended (added for record keeping) isn't "open" for anyone to pick up.
  if (new Date(shift.endUtc).getTime() <= Date.now()) return;
  const admins = await prisma.user.findMany({ where: { organizationId: org.organizationId, role: 'SUPERVISOR' } });
  const when = fmtRange(shift.startUtc, shift.endUtc, org.tz);
  for (const s of admins) {
    await deliver(org, 'EMAIL', s.email, `OPEN SHIFT: ${shift.name}`, `${when} is unfilled — ${reason}`, 'OPEN', shift.id);
  }
  await pushToAdmins(org.organizationId, {
    title: `Open shift: ${shift.name}`,
    body: `${when} is unfilled — ${reason}`,
    url: '/attention',
    // One alert per shift: a later change to the same shift replaces it.
    tag: `open-${shift.id}`,
    kind: 'OPEN',
  });
}
