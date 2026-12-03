import { fmtRange } from '@shift/core';
import { config, prisma } from './infra';
import type { Org } from './schedule';

/**
 * STUBBED notifications: every message is stored in the Notification table (per
 * business) and printed to the console. Swap `deliver()` for a real provider when
 * ready — nothing else needs to change. (Sign-in emails — verification, invites,
 * password resets — are sent by Supabase Auth, not here.)
 */
export type NotificationKind = 'ASSIGNED' | 'CHANGED' | 'OPEN' | 'CALLOUT' | 'UNASSIGNED';

interface Recipient {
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
  if (!config.notifyQuiet) console.log(`[notify:${channel}] → ${recipient}: ${subject} — ${body}`);
}

export async function notifyWorker(org: Org, kind: NotificationKind, to: Recipient, shift: ShiftLike, extra = '') {
  const when = fmtRange(shift.startUtc, shift.endUtc, org.tz);
  const subjects: Record<NotificationKind, string> = {
    ASSIGNED: 'You have been scheduled',
    CHANGED: 'Your shift changed',
    OPEN: 'Open shift available',
    CALLOUT: 'Call-out recorded',
    UNASSIGNED: 'You were removed from a shift',
  };
  const subject = subjects[kind];
  const body = `${to.name}: ${shift.name}, ${when}.${extra ? ' ' + extra : ''}`;
  if (to.email) await deliver(org, 'EMAIL', to.email, subject, body, kind, shift.id);
  if (to.phone) await deliver(org, 'SMS', to.phone, subject, body, kind, shift.id);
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
}
