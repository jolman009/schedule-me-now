import { z } from 'zod';
import { LEAVE_LABEL, type LeaveType, fmtRange, rankCandidates } from '@shift/core';
import { type AuthUser, HttpError, prisma } from './infra';
import { validateFor } from './assignmentRules';
import { getRules, loadAssignments, loadWorkers, toProfile, toTimes } from './schedule';
import { getTimeOffRules, recordsByWorker, toRecord, warningsFor } from './timeOffRules';
import { type AiResult, type AiSettings, fingerprint, runAi } from './ai';

/**
 * Short AI summaries of requests waiting on Needs attention. The server gathers the facts
 * (shifts affected, coverage, who could cover, rule warnings); the model only words them.
 * Only names, shift names and times, dates and notes are sent: never emails or phone numbers.
 */

const DAY = 86_400_000;

export type SummaryKind = 'time-off' | 'shift-request';

export const SUMMARY_SYSTEM = `You help the owner of a small business that schedules shift workers decide on requests from their staff.
You get the facts about one request, worked out by the scheduling app. Write a short summary for the owner:
- "summary": one or two plain sentences: what is asked and the main thing to know before deciding.
- "points": up to four short points: shifts affected and whether a shift would be short of people, who could cover (only people the facts list), and any rule warnings.
Use only the facts given. Never invent people, shifts, numbers or rules. Don't tell the owner what to decide.
Write in plain, friendly English without jargon. Use the names as given.`;

export const SUMMARY_JSON_SCHEMA = {
  type: 'object',
  properties: {
    summary: { type: 'string' },
    points: { type: 'array', items: { type: 'string' } },
  },
  required: ['summary', 'points'],
  additionalProperties: false,
};

export const SummaryShape = z.object({
  summary: z.string().trim().min(1).max(600),
  points: z.array(z.string().trim().min(1).max(300)).max(6),
});
export type Summary = z.infer<typeof SummaryShape>;

/** Up to 3 people who could take a shift with no rule broken and no warning. */
async function whoCouldCover(org: AuthUser, shift: { id: string; startUtc: Date; endUtc: Date }, exclude: string[]) {
  const [workers, rules] = await Promise.all([loadWorkers(org), getRules(org)]);
  const all = (await loadAssignments(org, new Date(shift.startUtc.getTime() - 8 * DAY), new Date(shift.endUtc.getTime() + 8 * DAY))).map(toTimes);
  return rankCandidates({ id: shift.id, start: shift.startUtc, end: shift.endUtc }, workers.filter((w) => w.active).map(toProfile), all, rules, org.tz, exclude)
    .filter((c) => c.eligible && c.issues.length === 0)
    .slice(0, 3)
    .map((c) => `${c.workerName} (${Math.round(c.weeklyHours)}h that week so far)`);
}

/** The facts about a pending time-off request, as plain lines. */
async function timeOffFacts(org: AuthUser, id: string) {
  const t = await prisma.timeOff.findFirst({ where: { id, organizationId: org.organizationId }, include: { worker: { select: { id: true, name: true } } } });
  if (!t) throw new HttpError(404, 'Request not found');
  if (t.status !== 'PENDING') throw new HttpError(409, 'Only waiting requests get a summary.');
  const name = t.worker.name;
  const rules = await getTimeOffRules(org);
  const records = await recordsByWorker(org, [t.workerId]);
  const warnings = warningsFor(org, rules, toRecord(t, org.tz), records.get(t.workerId) ?? [], { you: false, name }).map((w) => w.message);

  const mine = await prisma.assignment.findMany({
    where: { organizationId: org.organizationId, workerId: t.workerId, status: 'ASSIGNED', shift: { startUtc: { lt: t.endUtc }, endUtc: { gt: t.startUtc } } },
    include: { shift: { include: { assignments: { where: { status: 'ASSIGNED' }, select: { id: true } } } } },
    orderBy: { shift: { startUtc: 'asc' } },
    take: 10,
  });
  const shifts = [];
  for (const a of mine) {
    const s = a.shift;
    const without = s.assignments.length - 1;
    shifts.push({
      shift: `${s.name}, ${fmtRange(s.startUtc, s.endUtc, org.tz)}`,
      needs: s.headcount,
      onItNow: s.assignments.length,
      ifTheyDontWorkIt: `${without} of ${s.headcount}${without < s.headcount ? ' (short)' : ''}`,
      couldCover: s.endUtc.getTime() > Date.now() ? await whoCouldCover(org, s, [t.workerId]) : [],
    });
  }

  const othersOff = await prisma.timeOff.findMany({
    where: { organizationId: org.organizationId, workerId: { not: t.workerId }, status: { in: ['APPROVED', 'PENDING'] }, startUtc: { lt: t.endUtc }, endUtc: { gt: t.startUtc } },
    include: { worker: { select: { name: true } } },
    take: 10,
  });

  return {
    entityType: 'TimeOff',
    facts: {
      request: 'Time off',
      who: name,
      type: LEAVE_LABEL[t.type as LeaveType] ?? t.type,
      dates: fmtRange(t.startUtc, t.endUtc, org.tz),
      note: t.reason || '(none)',
      askedOn: t.createdAt.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: org.tz }),
      ruleWarnings: warnings,
      approvingDoesNotRemoveThemFromShifts: true,
      theirShiftsDuringIt: shifts,
      othersOffThen: othersOff.map((o) => `${o.worker.name} (${o.status === 'APPROVED' ? 'approved' : 'asked'})`),
    },
  };
}

/** The facts about a pickup or swap waiting for an admin. */
async function shiftRequestFacts(org: AuthUser, id: string) {
  const r = await prisma.shiftRequest.findFirst({
    where: { id, organizationId: org.organizationId },
    include: {
      requester: { select: { id: true, name: true } },
      targetWorker: { select: { id: true, name: true } },
      shift: { include: { assignments: { where: { status: 'ASSIGNED' }, select: { id: true } } } },
      assignment: { include: { shift: true } },
    },
  });
  if (!r) throw new HttpError(404, 'Request not found');
  if (r.status !== 'PENDING') throw new HttpError(409, 'Only waiting requests get a summary.');
  const shift = (s: { name: string; startUtc: Date; endUtc: Date }) => `${s.name}, ${fmtRange(s.startUtc, s.endUtc, org.tz)}`;
  const problems = (issues: { severity: string; message: string }[]) =>
    issues.map((i) => `${i.severity === 'error' ? 'Breaks a rule' : 'Warning'}: ${i.message}`);

  if (r.type === 'PICKUP') {
    const issues = await validateFor(org, { workerId: r.requesterId, shiftId: r.shiftId }).catch(() => []);
    return {
      entityType: 'ShiftRequest',
      facts: {
        request: 'Pick up an open shift',
        who: r.requester.name,
        shift: shift(r.shift),
        needs: r.shift.headcount,
        onItNow: r.shift.assignments.length,
        note: r.note || '(none)',
        checksForThem: problems(issues),
      },
    };
  }

  // Swap: the requester gives their shift to the coworker and takes the coworker's.
  const ignore = [r.assignmentId, r.targetAssignmentId].filter((x): x is string => !!x);
  const theyTake = await validateFor(org, { workerId: r.requesterId, shiftId: r.shiftId, ignoreAssignmentIds: ignore }).catch(() => []);
  const coworkerTakes =
    r.assignment && r.targetWorkerId
      ? await validateFor(org, { workerId: r.targetWorkerId, shiftId: r.assignment.shiftId, ignoreAssignmentIds: ignore }).catch(() => [])
      : [];
  return {
    entityType: 'ShiftRequest',
    facts: {
      request: 'Swap shifts (the coworker already agreed)',
      who: r.requester.name,
      coworker: r.targetWorker?.name ?? '(unknown)',
      requesterGives: r.assignment ? shift(r.assignment.shift) : '(their shift was removed)',
      requesterTakes: shift(r.shift),
      note: r.note || '(none)',
      checksForRequester: problems(theyTake),
      checksForCoworker: problems(coworkerTakes),
    },
  };
}

export function factsFor(org: AuthUser, kind: SummaryKind, id: string) {
  return kind === 'time-off' ? timeOffFacts(org, id) : shiftRequestFacts(org, id);
}

export function summaryPrompt(facts: object) {
  return `Facts about the request (from the scheduling app):\n${JSON.stringify(facts, null, 2)}`;
}

/** A summary made earlier from exactly these facts, if any. */
export async function cachedSummary(org: AuthUser, entityType: string, entityId: string, versionKey: string): Promise<Summary | null> {
  const row = await prisma.aiCall.findFirst({
    where: { organizationId: org.organizationId, feature: 'SUMMARY', entityType, entityId, versionKey, status: 'OK' },
    orderBy: { createdAt: 'desc' },
  });
  if (!row) return null;
  try {
    const parsed = SummaryShape.safeParse(JSON.parse(row.answer));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export async function makeSummary(org: AuthUser, settings: AiSettings, entityType: string, entityId: string, facts: object): Promise<AiResult<Summary>> {
  return runAi(org, settings, {
    feature: 'SUMMARY',
    system: SUMMARY_SYSTEM,
    prompt: summaryPrompt(facts),
    jsonSchema: SUMMARY_JSON_SCHEMA,
    shape: SummaryShape,
    entityType,
    entityId,
    versionKey: fingerprint(facts),
    createdBy: org.email,
    maxTokens: 4000,
  });
}
