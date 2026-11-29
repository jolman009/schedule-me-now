import { Router } from 'express';
import { z } from 'zod';
import PDFDocument from 'pdfkit';
import {
  addDays,
  earlyStartMinutes,
  effectiveInterval,
  fmtRange,
  localWallToUtc,
  minutesBetween,
  weekStartMonday,
  weeklyReport,
  EARLY_START_LABEL,
} from '@shift/core';
import { ah, config, prisma, requireAuth, requireSupervisor, HttpError } from '../infra';
import { coverageFor, getRules, loadAssignments, loadWorkers, toProfile, toTimes, AssignmentRow } from '../schedule';

export const reportsRouter = Router();
reportsRouter.use(requireAuth);

const DAY = 86_400_000;

/**
 * Coverage window for a week: Monday 12am → NEXT Monday 8am (matches the week view).
 * Includes the full Sunday 8pm–Monday 8am shift so its gap is never clipped at midnight.
 */
function scheduleWeek(monday: string) {
  return {
    from: localWallToUtc(monday, 0, config.tz),
    to: localWallToUtc(addDays(monday, 7, config.tz), 8 * 60, config.tz),
  };
}

reportsRouter.get(
  '/weekly',
  requireSupervisor,
  ah(async (req, res) => {
    const week = weekStartMonday(String(req.query.week ?? new Date().toISOString().slice(0, 10)), config.tz);
    const { from, to } = scheduleWeek(week);
    const [workers, rules, rows, coverage] = await Promise.all([
      loadWorkers(),
      getRules(),
      loadAssignments(from, to),
      coverageFor(from, to),
    ]);
    const report = weeklyReport(workers.map(toProfile), rows.map(toTimes), from, rules, config.tz);
    const openShifts = await prisma.shift.count({
      where: { startUtc: { gte: from, lt: to }, assignments: { none: { status: 'ASSIGNED' } } },
    });
    res.json({
      week,
      from,
      to,
      coveragePct: coverage.coveragePct,
      fullyCovered: coverage.fullyCovered,
      gaps: coverage.gaps,
      totalEarlyStartHours: Math.round(report.reduce((s, r) => s + r.earlyStartHours, 0) * 100) / 100,
      openShifts,
      workers: report.filter((r) => r.shifts > 0 || workers.find((w) => w.id === r.workerId)?.active),
    });
  }),
);

// ---------- exports ----------
const exportQuery = z.object({
  from: z.coerce.date(),
  to: z.coerce.date(),
  workerId: z.string().optional(),
});

/** Supervisors can export anything; workers only their own shifts. */
async function exportRows(req: Parameters<Parameters<typeof reportsRouter.get>[1]>[0]) {
  const q = exportQuery.parse(req.query);
  let workerId = q.workerId;
  if (req.user!.role !== 'SUPERVISOR') {
    if (!req.user!.workerId) throw new HttpError(403, 'No worker profile');
    workerId = req.user!.workerId;
  }
  const rows = (await loadAssignments(q.from, q.to, workerId ? { workerId } : {})).filter(
    (a) => a.shift.startUtc < q.to && a.shift.endUtc > q.from,
  );
  return { rows, ...q };
}

const csvCell = (v: unknown) => {
  const s = String(v ?? '');
  // Escape quotes and neutralise spreadsheet formula injection.
  const safe = /^[=+\-@]/.test(s) ? `'${s}` : s;
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

const localFmt = (d: Date | number) => fmtRange(d, d, config.tz).split(' – ')[0];

function rowView(a: AssignmentRow) {
  const t = toTimes(a);
  const iv = effectiveInterval(t);
  return {
    worker: a.worker.name,
    shift: a.shift.name,
    day: a.shift.localDate,
    officialStart: localFmt(a.shift.startUtc),
    officialEnd: localFmt(a.shift.endUtc),
    actualStart: a.actualStartUtc ? localFmt(a.actualStartUtc) : '',
    actualEnd: a.actualEndUtc ? localFmt(a.actualEndUtc) : '',
    hours: (minutesBetween(iv.start, iv.end) / 60).toFixed(2),
    earlyStartHours: (earlyStartMinutes(t) / 60).toFixed(2),
    status: a.status,
  };
}

reportsRouter.get(
  '/export/csv',
  ah(async (req, res) => {
    const { rows } = await exportRows(req);
    const header = ['Worker', 'Shift', 'Day', 'Official start', 'Official end', 'Actual start', 'Actual end', 'Hours', `Early start hours (${EARLY_START_LABEL})`, 'Status'];
    const lines = [header.map(csvCell).join(',')];
    for (const a of rows) lines.push(Object.values(rowView(a)).map(csvCell).join(','));
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="schedule.csv"');
    res.send(lines.join('\r\n'));
  }),
);

const icsDate = (d: Date) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
const icsText = (s: string) => s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\n/g, '\\n');

reportsRouter.get(
  '/export/ics',
  ah(async (req, res) => {
    const { rows } = await exportRows(req);
    const now = icsDate(new Date());
    const events = rows
      .filter((a) => a.status === 'ASSIGNED')
      .map((a) => {
        const iv = effectiveInterval(toTimes(a));
        const early = earlyStartMinutes(toTimes(a));
        const desc = `Official: ${fmtRange(a.shift.startUtc, a.shift.endUtc, config.tz)}${early ? `\nIncludes ${early / 60}h ${EARLY_START_LABEL}` : ''}`;
        return [
          'BEGIN:VEVENT',
          `UID:${a.id}@shift-scheduler`,
          `DTSTAMP:${now}`,
          `DTSTART:${icsDate(new Date(iv.start))}`,
          `DTEND:${icsDate(new Date(iv.end))}`,
          `SUMMARY:${icsText(`${a.shift.name} — ${a.worker.name}`)}`,
          `DESCRIPTION:${icsText(desc)}`,
          'END:VEVENT',
        ].join('\r\n');
      });
    res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="schedule.ics"');
    res.send(['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Shift Scheduler//EN', 'CALSCALE:GREGORIAN', ...events, 'END:VCALENDAR'].join('\r\n'));
  }),
);

reportsRouter.get(
  '/export/pdf',
  ah(async (req, res) => {
    const { rows, from, to } = await exportRows(req);
    const coverage = req.user!.role === 'SUPERVISOR' ? await coverageFor(from, to) : null;
    const doc = new PDFDocument({ size: 'LETTER', layout: 'landscape', margin: 36 });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'attachment; filename="schedule.pdf"');
    doc.pipe(res);
    doc.fontSize(16).text('Shift Schedule', { continued: false });
    doc.fontSize(10).fillColor('#333').text(`${fmtRange(from, to, config.tz)} (America/Chicago)`);
    if (coverage) {
      doc.moveDown(0.3).fillColor(coverage.fullyCovered ? '#065f46' : '#b91c1c').fontSize(12)
        .text(`Coverage: ${coverage.coveragePct}%${coverage.fullyCovered ? '' : ` — ${coverage.gaps.length} GAP(S)`}`);
      for (const g of coverage.gaps) doc.fontSize(10).text(`  ${g.label} (${(g.minutes / 60).toFixed(2)}h)`);
    }
    doc.moveDown(0.5).fillColor('#000');
    const cols = [
      ['Worker', 110], ['Shift', 110], ['Official', 230], ['Actual', 150], ['Hours', 45], ['Early h', 50], ['Status', 70],
    ] as const;
    const drawRow = (vals: string[], bold = false) => {
      const y = doc.y;
      let x = doc.page.margins.left;
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(9);
      vals.forEach((v, i) => {
        doc.text(v, x, y, { width: cols[i][1] - 4 });
        x += cols[i][1];
      });
      doc.moveDown(0.4);
      doc.x = doc.page.margins.left;
      if (doc.y > doc.page.height - 50) doc.addPage();
    };
    drawRow(cols.map((c) => c[0]), true);
    for (const a of rows) {
      const v = rowView(a);
      drawRow([
        v.worker,
        v.shift,
        fmtRange(a.shift.startUtc, a.shift.endUtc, config.tz),
        v.actualStart || v.actualEnd ? `${v.actualStart || '—'} → ${v.actualEnd || '—'}` : '',
        v.hours,
        v.earlyStartHours === '0.00' ? '' : v.earlyStartHours,
        v.status,
      ]);
    }
    doc.moveDown().fontSize(8).fillColor('#555').text(`Early start hours are flagged "${EARLY_START_LABEL}".`);
    doc.end();
  }),
);

export { scheduleWeek, DAY };
