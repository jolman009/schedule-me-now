import { fmtRange } from '@shift/core';
import { config, prisma } from './infra';

/**
 * STUBBED notifications: every message is stored in the Notification table and
 * printed to the console. Swap `deliver()` for a real provider (SendGrid, Twilio…)
 * when ready — nothing else needs to change.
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

async function deliver(channel: 'EMAIL' | 'SMS', recipient: string, subject: string, body: string, kind: NotificationKind, shiftId?: string) {
  await prisma.notification.create({ data: { channel, recipient, subject, body, kind, shiftId } });
  if (!config.notifyQuiet) console.log(`[notify:${channel}] → ${recipient}: ${subject} — ${body}`);
}

export async function notifyWorker(kind: NotificationKind, to: Recipient, shift: ShiftLike, extra = '') {
  const when = fmtRange(shift.startUtc, shift.endUtc, config.tz);
  const subjects: Record<NotificationKind, string> = {
    ASSIGNED: 'You have been scheduled',
    CHANGED: 'Your shift changed',
    OPEN: 'Open shift available',
    CALLOUT: 'Call-out recorded',
    UNASSIGNED: 'You were removed from a shift',
  };
  const subject = subjects[kind];
  const body = `${to.name}: ${shift.name}, ${when} (America/Chicago).${extra ? ' ' + extra : ''}`;
  if (to.email) await deliver('EMAIL', to.email, subject, body, kind, shift.id);
  if (to.phone) await deliver('SMS', to.phone, subject, body, kind, shift.id);
}

/** Tell supervisors a shift is open (unfilled). */
export async function notifyOpenShift(shift: ShiftLike, reason: string) {
  const supervisors = await prisma.user.findMany({ where: { role: 'SUPERVISOR' } });
  const when = fmtRange(shift.startUtc, shift.endUtc, config.tz);
  for (const s of supervisors) {
    await deliver('EMAIL', s.email, `OPEN SHIFT: ${shift.name}`, `${when} is unfilled — ${reason}`, 'OPEN', shift.id);
  }
}
