/**
 * "Download all data": one zip file with everything a business has.
 *
 * While the database is on Supabase's Free plan (no restorable backups), this download is
 * the business's backup, so it must hold every record needed to see or rebuild its data:
 *
 * - export.json: every table for this business, complete, with ids so records link up.
 * - CSV sheets for the main lists (workers, shifts with who works them, time off, clock
 *   punches, shift requests), to open in a spreadsheet.
 * - README.txt: what each file holds and how times are written.
 *
 * Left out on purpose: legacy password hashes (unused since the move to Supabase sign-in).
 */
import { Router } from 'express';
import { strToU8, zipSync } from 'fflate';
import { DateTime } from 'luxon';
import { ah, audit, prisma, requireAuth, requireSupervisor } from '../infra';

export const exportAllRouter = Router();
exportAllRouter.use(requireAuth, requireSupervisor);

export const EXPORT_FORMAT = 'schedule-me-now-export';
export const EXPORT_VERSION = 1;

/** Everything this business has, table by table. */
export async function collectBusinessData(organizationId: string) {
  const where = { organizationId };
  const byCreated = { orderBy: { id: 'asc' as const } };
  const [
    business,
    users,
    workers,
    availability,
    wageRates,
    positions,
    shiftTemplates,
    shifts,
    assignments,
    timeOff,
    shiftRequests,
    timePunches,
    holidays,
    settings,
    alerts,
    notifications,
    auditLog,
    aiCalls,
  ] = await Promise.all([
    prisma.organization.findUniqueOrThrow({ where: { id: organizationId } }),
    prisma.user.findMany({
      where,
      ...byCreated,
      // Legacy sign-in fields are left out: unused, and a password hash never leaves the server.
      select: { id: true, authUserId: true, email: true, name: true, role: true, isOwner: true, workerId: true, createdAt: true },
    }),
    prisma.worker.findMany({ where, ...byCreated }),
    prisma.availability.findMany({ where: { worker: where }, ...byCreated }),
    prisma.wageRate.findMany({ where, ...byCreated }),
    prisma.position.findMany({ where, ...byCreated }),
    prisma.shiftTemplate.findMany({ where, ...byCreated }),
    prisma.shift.findMany({ where, orderBy: { startUtc: 'asc' } }),
    prisma.assignment.findMany({ where, ...byCreated }),
    prisma.timeOff.findMany({ where, ...byCreated }),
    prisma.shiftRequest.findMany({ where, ...byCreated }),
    prisma.timePunch.findMany({ where, orderBy: { atUtc: 'asc' } }),
    prisma.holiday.findMany({ where, orderBy: { date: 'asc' } }),
    prisma.setting.findMany({ where }),
    prisma.alert.findMany({ where, orderBy: { createdAt: 'asc' } }),
    prisma.notification.findMany({ where, orderBy: { createdAt: 'asc' } }),
    prisma.auditLog.findMany({ where, orderBy: { createdAt: 'asc' } }),
    prisma.aiCall.findMany({ where, orderBy: { createdAt: 'asc' } }),
  ]);
  const tables = {
    users,
    workers,
    availability,
    wageRates,
    positions,
    shiftTemplates,
    shifts,
    assignments,
    timeOff,
    shiftRequests,
    timePunches,
    holidays,
    settings,
    alerts,
    notifications,
    auditLog,
    aiCalls,
  };
  return { business, tables };
}

// ---------- CSV ----------
type Cell = string | number | boolean | null | undefined | Date;

function csvCell(v: Cell): string {
  if (v === null || v === undefined) return '';
  let s = v instanceof Date ? v.toISOString() : String(v);
  // A cell starting with = + - @ would run as a formula in a spreadsheet; prefix a quote.
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(header: string[], rows: Cell[][]): string {
  return [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

/** "2026-12-17 09:00" in the business's time zone, for the spreadsheet sheets. */
const local = (d: Date | null | undefined, tz: string) =>
  d ? DateTime.fromJSDate(d).setZone(tz).toFormat('yyyy-MM-dd HH:mm') : '';

export function buildExportZip(data: Awaited<ReturnType<typeof collectBusinessData>>, exportedAt = new Date()) {
  const { business, tables } = data;
  const tz = business.timezone;
  const workerName = new Map(tables.workers.map((w) => [w.id, w.name]));
  const nameOf = (id: string | null | undefined) => (id ? (workerName.get(id) ?? '') : '');
  const counts = Object.fromEntries(Object.entries(tables).map(([k, v]) => [k, v.length]));

  const json = {
    format: EXPORT_FORMAT,
    version: EXPORT_VERSION,
    exportedAt: exportedAt.toISOString(),
    business,
    counts,
    tables,
  };

  const byShift = new Map<string, string[]>();
  for (const a of tables.assignments) {
    if (a.status !== 'ASSIGNED') continue;
    byShift.set(a.shiftId, [...(byShift.get(a.shiftId) ?? []), nameOf(a.workerId)]);
  }

  const workersCsv = toCsv(
    ['id', 'name', 'email', 'phone', 'active', 'max_weekly_hours', 'notes'],
    tables.workers.map((w) => [w.id, w.name, w.email, w.phone, w.active, w.maxWeeklyHours, w.notes]),
  );
  const shiftsCsv = toCsv(
    ['id', 'name', 'start_local', 'end_local', 'headcount', 'assigned', 'notes', 'start_utc', 'end_utc'],
    tables.shifts.map((s) => [
      s.id,
      s.name,
      local(s.startUtc, tz),
      local(s.endUtc, tz),
      s.headcount,
      (byShift.get(s.id) ?? []).join('; '),
      s.notes,
      s.startUtc,
      s.endUtc,
    ]),
  );
  const timeOffCsv = toCsv(
    ['id', 'worker', 'type', 'start_local', 'end_local', 'status', 'reason', 'decision_note', 'start_utc', 'end_utc'],
    tables.timeOff.map((t) => [
      t.id,
      nameOf(t.workerId),
      t.type,
      local(t.startUtc, tz),
      local(t.endUtc, tz),
      t.status,
      t.reason,
      t.decisionNote,
      t.startUtc,
      t.endUtc,
    ]),
  );
  const punchesCsv = toCsv(
    ['id', 'worker', 'type', 'time_local', 'source', 'edited_by', 'edit_reason', 'time_utc'],
    tables.timePunches.map((p) => [p.id, nameOf(p.workerId), p.type, local(p.atUtc, tz), p.source, p.editedByName, p.editReason, p.atUtc]),
  );
  const requestsCsv = toCsv(
    ['id', 'type', 'status', 'from_worker', 'coworker', 'shift_id', 'note', 'decision_note', 'created_utc'],
    tables.shiftRequests.map((r) => [
      r.id,
      r.type,
      r.status,
      nameOf(r.requesterId),
      nameOf(r.targetWorkerId),
      r.shiftId,
      r.note,
      r.decisionNote,
      r.createdAt,
    ]),
  );

  const readme = [
    `Schedule Me Now: all data for ${business.name}`,
    `Downloaded ${exportedAt.toISOString()} (UTC).`,
    '',
    'export.json   Every record this business has, table by table, with ids that link them.',
    '              This is the complete copy. Keep it somewhere safe: it holds personal details.',
    'workers.csv, shifts.csv, time-off.csv, time-punches.csv, shift-requests.csv',
    '              The main lists, to open in a spreadsheet.',
    '',
    `Times ending in _local are in the business's time zone (${tz}).`,
    'Times ending in _utc, and every time in export.json, are UTC (ISO 8601).',
    '',
    'Counts: ' + Object.entries(counts).map(([k, v]) => `${k} ${v}`).join(', '),
    '',
  ].join('\r\n');

  return zipSync({
    'README.txt': strToU8(readme),
    'export.json': strToU8(JSON.stringify(json, null, 2)),
    'workers.csv': strToU8(workersCsv),
    'shifts.csv': strToU8(shiftsCsv),
    'time-off.csv': strToU8(timeOffCsv),
    'time-punches.csv': strToU8(punchesCsv),
    'shift-requests.csv': strToU8(requestsCsv),
  });
}

exportAllRouter.get(
  '/',
  ah(async (req, res) => {
    const user = req.user!;
    const data = await collectBusinessData(user.organizationId);
    const zip = buildExportZip(data);
    const counts = Object.fromEntries(Object.entries(data.tables).map(([k, v]) => [k, v.length]));
    await audit(user, 'data.export', 'Organization', user.organizationId, 'Downloaded all business data', undefined, counts);

    const day = DateTime.now().setZone(user.tz).toFormat('yyyy-MM-dd');
    const slug = data.business.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'business';
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${slug}-all-data-${day}.zip"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(Buffer.from(zip));
  }),
);
