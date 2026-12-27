import { type Issue, hasErrors, rankCandidates, relaxForEndedShift, validateActualTimes, validateAssignment } from '@shift/core';
import { type AuthUser, HttpError, audit, prisma } from './infra';
import { addAlert, notifyOpenShift, notifyWorker } from './notify';
import { type Org, getRules, getWorker, loadAssignments, loadWorkers, toProfile, toTimes } from './schedule';

/**
 * The rules for putting people on shifts, shared by the admin's schedule routes and the
 * worker app's shift requests (pickups, swaps, call-outs), so both follow the same checks.
 */

const DAY = 86_400_000;

/** A shift in this business, or 404 (also for ids that belong to another business). */
export async function getShift(org: Org, id: string) {
  const shift = await prisma.shift.findFirst({
    where: { id, organizationId: org.organizationId },
    include: { template: true, assignments: { include: { worker: true } } },
  });
  if (!shift) throw new HttpError(404, 'Shift not found');
  return shift;
}

/** An assignment in this business, or 404. */
export async function getAssignment(org: Org, id: string) {
  const a = await prisma.assignment.findFirst({
    where: { id, organizationId: org.organizationId },
    include: { worker: true, shift: true },
  });
  if (!a) throw new HttpError(404, 'Assignment not found');
  return a;
}

interface AssignmentCheck {
  workerId: string;
  actualStart?: Date | null;
  actualEnd?: Date | null;
  ignoreAssignmentIds?: string[];
}

/** What the checks need to know about a shift, so one that isn't saved yet can be checked too. */
export interface ShiftToCheck {
  id: string;
  name: string;
  startUtc: Date;
  endUtc: Date;
  headcount: number;
  template: { earlyStartAllowed: boolean; maxEarlyStartMinutes: number } | null;
  assignments: { id: string; status: string; workerId: string }[];
}

/** Run all validation for putting a worker on a shift with optional actual times. */
export async function validateFor(org: Org, params: AssignmentCheck & { shiftId: string }): Promise<Issue[]> {
  return validateOnShift(org, await getShift(org, params.shiftId), params);
}

/** The same checks for a shift already in hand (e.g. one about to be created). */
export async function validateOnShift(org: Org, shift: ShiftToCheck, params: AssignmentCheck): Promise<Issue[]> {
  // getWorker 404s for a worker from another business, so they can't be assigned here.
  const worker = await getWorker(org, params.workerId);
  const rules = await getRules(org);
  const theirs = (await loadAssignments(org, new Date(shift.startUtc.getTime() - 8 * DAY), new Date(shift.endUtc.getTime() + 8 * DAY), { workerId: worker.id }))
    .filter((a) => !params.ignoreAssignmentIds?.includes(a.id))
    .map(toTimes);
  const issues = validateAssignment({
    worker: toProfile(worker),
    shift: { id: shift.id, start: shift.startUtc, end: shift.endUtc },
    actualStart: params.actualStart,
    actualEnd: params.actualEnd,
    workerAssignments: theirs,
    rules,
    tz: org.tz,
  });
  issues.push(
    ...validateActualTimes({
      officialStart: shift.startUtc,
      officialEnd: shift.endUtc,
      actualStart: params.actualStart,
      actualEnd: params.actualEnd,
      earlyStartAllowed: shift.template?.earlyStartAllowed ?? false,
      maxEarlyStartMinutes: shift.template?.maxEarlyStartMinutes ?? 0,
    }),
  );
  // Headcount: extra people are allowed (handoffs, training) but flagged.
  const others = shift.assignments.filter(
    (a) => a.status === 'ASSIGNED' && a.workerId !== worker.id && !params.ignoreAssignmentIds?.includes(a.id),
  );
  if (others.length >= shift.headcount) {
    issues.push({
      code: 'OVERSTAFFED',
      severity: 'warning',
      message: `${shift.name} needs ${shift.headcount} ${shift.headcount === 1 ? 'person' : 'people'} and already has ${others.length}`,
    });
  }
  // Recording who worked a shift that has already ended: planning rules only warn.
  return shift.endUtc.getTime() <= Date.now() ? relaxForEndedShift(issues) : issues;
}

export function assertNoErrors(issues: Issue[]) {
  if (hasErrors(issues)) {
    throw new HttpError(422, issues.filter((i) => i.severity === 'error').map((i) => i.message).join('; '), {
      code: 'VALIDATION',
      issues,
    });
  }
}

type AssignmentWithPeople = Awaited<ReturnType<typeof getAssignment>>;

/**
 * Record a call-out: the worker won't work this shift. Always allowed (it's a fact, not a
 * choice). Tells the worker and the admins, offers the shift to the 3 best eligible
 * replacements, cancels swap requests that involved it, and returns everyone ranked.
 */
export async function recordCallout(org: AuthUser, before: AssignmentWithPeople, reason: string, by: 'ADMIN' | 'WORKER') {
  const a = await prisma.assignment.update({
    where: { id: before.id },
    data: { status: 'CALLED_OUT', calloutReason: reason },
    include: { worker: true, shift: true },
  });
  const who = by === 'WORKER' ? ' (from the worker app)' : '';
  await audit(org, 'assignment.callout', 'Assignment', a.id, `${a.worker.name} called out of ${a.shift.name} (${a.shift.localDate})${who}${reason ? ': ' + reason : ''}`, before, a);
  await notifyWorker(org, 'CALLOUT', a.worker, a.shift, reason);
  await notifyOpenShift(org, a.shift, `${a.worker.name} called out${reason ? ': ' + reason : ''}`);
  await cancelSwapsFor(org, [a.id], `${a.worker.name} called out of that shift.`);

  const [workers, rules] = await Promise.all([loadWorkers(org), getRules(org)]);
  const all = (await loadAssignments(org, new Date(a.shift.startUtc.getTime() - 8 * DAY), new Date(a.shift.endUtc.getTime() + 8 * DAY))).map(toTimes);
  const replacements = rankCandidates(
    { id: a.shiftId, start: a.shift.startUtc, end: a.shift.endUtc },
    workers.filter((w) => w.active).map(toProfile),
    all,
    rules,
    org.tz,
    [a.workerId],
  );
  // Offer the open shift to the top 3 eligible replacements. They can pick it up in the worker app.
  for (const r of replacements.filter((x) => x.eligible).slice(0, 3)) {
    const w = workers.find((x) => x.id === r.workerId)!;
    await notifyWorker(org, 'OPEN', w, a.shift, 'Open the Stratos app to pick it up, or reply to your supervisor.');
  }
  return { assignment: a, replacements };
}

/** Check a swap of the workers on two assignments in both directions. Returns the warnings. */
export async function validateSwap(org: Org, a: AssignmentWithPeople, b: AssignmentWithPeople) {
  if (a.workerId === b.workerId) throw new HttpError(400, 'Both shifts belong to the same worker');
  if (a.status !== 'ASSIGNED' || b.status !== 'ASSIGNED') throw new HttpError(409, 'One of these shifts was called out, so it can’t be swapped.', { code: 'BAD_STATE' });
  const ignore = [a.id, b.id];
  const issues = [
    ...(await validateFor(org, { workerId: b.workerId, shiftId: a.shiftId, ignoreAssignmentIds: ignore })),
    ...(await validateFor(org, { workerId: a.workerId, shiftId: b.shiftId, ignoreAssignmentIds: ignore })),
  ];
  assertNoErrors(issues);
  return issues.filter((i) => i.severity === 'warning');
}

/** Swap the workers on two assignments (already validated) and tell both of them. */
export async function applySwap(org: AuthUser, a: AssignmentWithPeople, b: AssignmentWithPeople, note = 'Swap approved.') {
  await prisma.$transaction([
    prisma.assignment.update({ where: { id: a.id }, data: { workerId: b.workerId, actualStartUtc: null, actualEndUtc: null } }),
    prisma.assignment.update({ where: { id: b.id }, data: { workerId: a.workerId, actualStartUtc: null, actualEndUtc: null } }),
  ]);
  await audit(org, 'assignment.swap', 'Assignment', `${a.id},${b.id}`, `Swapped ${a.worker.name} (${a.shift.name} ${a.shift.localDate}) with ${b.worker.name} (${b.shift.name} ${b.shift.localDate})`, { a, b });
  await notifyWorker(org, 'CHANGED', a.worker, b.shift, note);
  await notifyWorker(org, 'CHANGED', b.worker, a.shift, note);
  // Any other swap requests for these two shifts are now out of date.
  await cancelSwapsFor(org, [a.id, b.id], 'One of the shifts was swapped with someone else.');
}

/**
 * Close open swap requests that involve these assignments (the shift was called out,
 * swapped or removed), and tell the people who asked.
 */
export async function cancelSwapsFor(org: Pick<Org, 'organizationId'>, assignmentIds: string[], why: string) {
  const open = await prisma.shiftRequest.findMany({
    where: {
      organizationId: org.organizationId,
      type: 'SWAP',
      status: { in: ['WAITING_FOR_COWORKER', 'PENDING'] },
      OR: [{ assignmentId: { in: assignmentIds } }, { targetAssignmentId: { in: assignmentIds } }],
    },
  });
  if (!open.length) return;
  for (const r of open) {
    await prisma.shiftRequest.update({ where: { id: r.id }, data: { status: 'CANCELLED', decisionNote: why, decidedAt: new Date() } });
    await addAlert(org, r.requesterId, { kind: 'SWAP_CANCELLED', title: 'Swap request closed', body: `Your swap request was closed. ${why}`, shiftId: r.shiftId });
  }
}
