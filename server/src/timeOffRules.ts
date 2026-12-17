import type { TimeOff } from '@prisma/client';
import {
  type LeaveRecord,
  type LeaveWarning,
  type TimeOffRules,
  checkTimeOff,
  leaveBalances,
  withDefaults,
} from '@shift/core';
import { prisma } from './infra';
import { type Org, todayIn } from './schedule';

/**
 * The business's time-off rules (allowances, notice, no-time-off dates) and the balances and
 * warnings worked out from them. Stored as the `timeOffRules` setting; no setting = no rules.
 */

const KEY = 'timeOffRules';

export async function getTimeOffRules(org: Pick<Org, 'organizationId'>): Promise<TimeOffRules> {
  const row = await prisma.setting.findUnique({ where: { organizationId_key: { organizationId: org.organizationId, key: KEY } } });
  return withDefaults(row ? JSON.parse(row.value) : null);
}

export async function saveTimeOffRules(org: Pick<Org, 'organizationId'>, rules: TimeOffRules) {
  const value = JSON.stringify(rules);
  await prisma.setting.upsert({
    where: { organizationId_key: { organizationId: org.organizationId, key: KEY } },
    create: { organizationId: org.organizationId, key: KEY, value },
    update: { value },
  });
}

/** The local dates a time-off row covers (rows an admin added have exact times instead). */
export function datesOf(t: Pick<TimeOff, 'startDate' | 'endDate' | 'startUtc' | 'endUtc'>, tz: string) {
  const local = (d: Date) => d.toLocaleDateString('en-CA', { timeZone: tz });
  return {
    startDate: t.startDate ?? local(t.startUtc),
    endDate: t.endDate ?? local(new Date(t.endUtc.getTime() - 1)),
  };
}

export const toRecord = (t: TimeOff, tz: string): LeaveRecord => ({ id: t.id, type: t.type, status: t.status, ...datesOf(t, tz) });

/** Approved and pending time off for these workers, as records per worker. */
export async function recordsByWorker(org: Org, workerIds?: string[]) {
  const rows = await prisma.timeOff.findMany({
    where: {
      organizationId: org.organizationId,
      status: { in: ['APPROVED', 'PENDING'] },
      ...(workerIds ? { workerId: { in: workerIds } } : {}),
    },
  });
  const map = new Map<string, LeaveRecord[]>();
  for (const r of rows) map.set(r.workerId, [...(map.get(r.workerId) ?? []), toRecord(r, org.tz)]);
  return map;
}

/** Warnings for a request, worded for the worker ("You have…") or for an admin ("Ann has…"). */
export function warningsFor(
  org: Org,
  rules: TimeOffRules,
  request: { id?: string; type: string; startDate: string; endDate: string },
  records: LeaveRecord[],
  who: { you: boolean; name?: string },
): LeaveWarning[] {
  return checkTimeOff(rules, request, records, todayIn(org), who);
}

export const thisYear = (org: Org) => Number(todayIn(org).slice(0, 4));

export { leaveBalances };
