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
  toLocal,
  weekStartOf,
  weeklyReport,
  EARLY_START_LABEL,
} from '@shift/core';
import { ah, prisma, requireAuth, requireSupervisor, HttpError } from '../infra';
import { coverageFor, getRules, loadAssignments, loadWorkers, payFor, toProfile, toTimes, wagesByWorker, AssignmentRow, type Org } from '../schedule';

export const reportsRouter = Router();
reportsRouter.use(requireAuth);

const DAY = 86_400_000;

/**
 * Coverage window for a week: first day 12am → 8am on the first day of the NEXT week
 * (matches the week view). Includes the last day's overnight shift (e.g. Sunday 8pm–
 * Monday 8am) so its gap is never clipped at midnight.
 */
function scheduleWeek(firstDay: string, tz: string) {
  return {
    from: localWallToUtc(firstDay, 0, tz),
    to: localWallToUtc(addDays(firstDay, 7, tz), 8 * 60, tz),
  };
}

reportsRouter.get(
  '/weekly',
  requireSupervisor,
  ah(async (req, res) => {
    const org = req.user!;
    const week = weekStartOf(String(req.query.week ?? new Date().toISOString().slice(0, 10)), org.tz, org.weekStartsOn);
    const { from, to } = scheduleWeek(week, org.tz);
    const [workers, rules, rows, coverage] = await Promise.all([
      loadWorkers(org),
      getRules(org),
      loadAssignments(org, from, to),
      coverageFor(org, from, to),
    ]);
    const report = weeklyReport(workers.map(toProfile), rows.map(toTimes), from, rules, org.tz);
    // Earnings for the hours worked in this week. A shift that crosses into the next week
    // is split at midnight: only its hours in this week count here.
    const pay = await payFor(org, from, to);
    const weekPay = rows.flatMap((r) => {
      const p = pay.get(r.id);
      const part = p?.parts.find((x) => x.week === week);
      return p && part ? [{ ...part, workerId: p.workerId }] : [];
    });
    const payOf = (workerId: string) => {
      const mine = weekPay.filter((p) => p.workerId === workerId);
      const sum = (f: (p: (typeof mine)[number]) => number) => Math.round(mine.reduce((s, p) => s + f(p), 0) * 100) / 100;
      return {
        regularHours: sum((p) => p.regularHours),
        premiumHours: sum((p) => p.premiumHours),
        holidayHours: sum((p) => p.holidayHours),
        payCents: mine.some((p) => p.cents != null) ? mine.reduce((s, p) => s + (p.cents ?? 0), 0) : null,
        missingWage: mine.some((p) => p.cents == null),
      };
    };
    const withPay = report.map((r) => ({ ...r, ...payOf(r.workerId) }));
    const openShifts = await prisma.shift.count({
      where: {
        organizationId: org.organizationId,
        startUtc: { gte: from, lt: to },
        assignments: { none: { status: 'ASSIGNED' } },
      },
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
      totalPayCents: weekPay.some((p) => p.cents != null) ? weekPay.reduce((s, p) => s + (p.cents ?? 0), 0) : null,
      workers: withPay.filter((r) => r.shifts > 0 || workers.find((w) => w.id === r.workerId)?.active),
    });
  }),
);

/**
 * Worker weekly earnings: every shift a worker worked in the week, in time order, with the
 * hours paid at their hourly wage, the hours paid at time and a half (overtime and holidays),
 * a running weekly total, and the moment they reached the overtime threshold (e.g. 40h).
 * Admins only. `workerId` narrows it to one worker.
 */
const earningsQuery = z.object({ week: z.string().max(10).optional(), workerId: z.string().max(64).optional() });

reportsRouter.get(
  '/earnings',
  requireSupervisor,
  ah(async (req, res) => {
    res.json(await earningsReport(req.user!, earningsQuery.parse(req.query)));
  }),
);

/** The same report as a spreadsheet: one row per shift, a week total per worker, and the 40-hour mark. */
reportsRouter.get(
  '/earnings/export/csv',
  requireSupervisor,
  ah(async (req, res) => {
    const org = req.user!;
    const q = earningsQuery.parse(req.query);
    const report = await earningsReport(org, q);
    const limit = report.overtimeWeeklyHours;
    const money = (c: number | null | undefined) => (c == null ? '' : (c / 100).toFixed(2));
    const num = (n: number) => String(Math.round(n * 100) / 100);
    const header = [
      'Worker', 'Day', 'Shift', 'Start', 'End', 'Unpaid break (min)', 'Paid hours', 'Week total hours', 'Hourly wage',
      'Hours at hourly wage', 'Pay at hourly wage', 'Hours at overtime wage (1.5x)', 'Overtime hours', 'Holiday hours',
      'Pay at overtime wage', 'Earnings', `${limit} hours reached`,
    ];
    const lines = [[`Worker earnings, week of ${report.week}`].map(csvCell).join(','), header.map(csvCell).join(',')];
    // Only workers who worked that week (or the one asked for).
    for (const w of report.workers.filter((x) => q.workerId || x.shifts.length)) {
      for (const s of w.shifts) {
        lines.push(
          [
            w.workerName, localDateOf(s.start, org.tz), s.continuesIntoNextWeek ? `${s.shiftName} (until midnight; the rest counts toward next week)` : s.continuesFromLastWeek ? `${s.shiftName} (from midnight; started last week)` : s.shiftName, localFmt(new Date(s.start), org.tz), localFmt(new Date(s.end), org.tz),
            s.breakMinutes, num(s.hours), num(s.weekHoursAfter), money(s.rateCents),
            num(s.regularHours), money(s.regularCents), num(s.premiumHours), num(s.overtimeHours), num(s.holidayHours),
            money(s.premiumCents), s.cents == null ? 'No wage set' : money(s.cents),
            s.thresholdReachedAt ? localFmt(new Date(s.thresholdReachedAt), org.tz) : '',
          ].map(csvCell).join(','),
        );
      }
      lines.push(
        [
          w.workerName, '', 'Week total', '', '', '', num(w.hours), '', money(w.currentWageCents),
          num(w.regularHours), money(w.regularCents), num(w.premiumHours), num(w.overtimeHours), num(w.holidayHours),
          money(w.premiumCents), money(w.cents),
          w.thresholdReachedAt ? `Reached ${localFmt(new Date(w.thresholdReachedAt), org.tz)}` : `Not reached (${num(Math.max(0, limit - w.hours))}h to go)`,
        ].map(csvCell).join(','),
      );
    }
    const who = q.workerId ? report.workers[0]?.workerName.toLowerCase().replace(/[^a-z0-9]+/g, '-') : 'all-workers';
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="earnings-${who}-${report.week}.csv"`);
    res.send(lines.join('\r\n'));
  }),
);

async function earningsReport(org: Org, q: z.infer<typeof earningsQuery>) {
  const week = weekStartOf(q.week ?? new Date().toISOString().slice(0, 10), org.tz, org.weekStartsOn);
  const from = localWallToUtc(week, 0, org.tz);
  const to = localWallToUtc(addDays(week, 7, org.tz), 0, org.tz);
  const [workers, rules, rows, wages, pay] = await Promise.all([
    loadWorkers(org),
    getRules(org),
    loadAssignments(org, from, to, q.workerId ? { workerId: q.workerId } : {}),
    wagesByWorker(org),
    payFor(org, from, to),
  ]);
  if (q.workerId && !workers.some((w) => w.id === q.workerId)) throw new HttpError(404, 'Worker not found');

  // Hours count toward the week they are worked in: a shift that crosses into the next week
  // (e.g. Sat 8pm–Sun 8am) is split at midnight, and only the part in this week is listed.
  const inWeek = rows
    .filter((r) => r.status === 'ASSIGNED')
    .flatMap((r) => {
      const p = pay.get(r.id)?.parts.find((x) => x.week === week);
      return p ? [{ r, pay: p }] : [];
    })
    .sort((a, b) => a.pay.start - b.pay.start);

  const r2 = (n: number) => Math.round(n * 100) / 100;
  const list = workers
    .filter((w) => (q.workerId ? w.id === q.workerId : w.active || inWeek.some((x) => x.r.workerId === w.id)))
    .map((w) => {
      const mine = inWeek.filter((x) => x.r.workerId === w.id);
      const sum = (f: (p: (typeof mine)[number]['pay']) => number) => r2(mine.reduce((s, x) => s + f(x.pay), 0));
      const anyWage = mine.some((x) => x.pay.cents != null);
      const reached = mine.find((x) => x.pay.thresholdReachedAt != null);
      return {
        workerId: w.id,
        workerName: w.name,
        currentWageCents: wages.get(w.id)?.current?.cents ?? null,
        hours: sum((p) => p.hours),
        regularHours: sum((p) => p.regularHours),
        premiumHours: sum((p) => p.premiumHours),
        overtimeHours: sum((p) => p.overtimeHours),
        holidayHours: sum((p) => p.holidayHours),
        regularCents: anyWage ? mine.reduce((s, x) => s + (x.pay.regularCents ?? 0), 0) : null,
        premiumCents: anyWage ? mine.reduce((s, x) => s + (x.pay.premiumCents ?? 0), 0) : null,
        cents: anyWage ? mine.reduce((s, x) => s + (x.pay.cents ?? 0), 0) : null,
        missingWage: mine.some((x) => x.pay.cents == null),
        thresholdReachedAt: reached ? new Date(reached.pay.thresholdReachedAt!).toISOString() : null,
        thresholdShiftName: reached?.r.shift.name ?? null,
        shifts: mine.map(({ r, pay: p }) => {
          const iv = effectiveInterval(toTimes(r));
          const whole = pay.get(r.id)!;
          return {
            ...p,
            assignmentId: r.id,
            shiftId: r.shiftId,
            shiftName: r.shift.name,
            localDate: r.shift.localDate,
            // The hours in this week; the whole shift's times are in shiftStart/shiftEnd.
            start: new Date(p.start).toISOString(),
            end: new Date(p.end).toISOString(),
            shiftStart: new Date(iv.start).toISOString(),
            shiftEnd: new Date(iv.end).toISOString(),
            continuesFromLastWeek: p.start > iv.start,
            continuesIntoNextWeek: p.end < iv.end,
            shiftHours: whole.hours,
            breakMinutes: r.shift.breakMinutes,
            thresholdReachedAt: p.thresholdReachedAt == null ? null : new Date(p.thresholdReachedAt).toISOString(),
          };
        }),
      };
    });

  return { week, from, to, overtimeWeeklyHours: rules.overtimeWeeklyHours, premiumMultiplier: 1.5, workers: list };
}

// ---------- exports ----------
const exportQuery = z.object({
  from: z.coerce.date(),
  to: z.coerce.date(),
  workerId: z.string().max(64).optional(),
});

/** Supervisors can export anything; workers only their own shifts. */
async function exportRows(req: Parameters<Parameters<typeof reportsRouter.get>[1]>[0]) {
  const q = exportQuery.parse(req.query);
  let workerId = q.workerId;
  if (req.user!.role !== 'SUPERVISOR') {
    if (!req.user!.workerId) throw new HttpError(403, 'No worker profile');
    workerId = req.user!.workerId;
  }
  const org = req.user!;
  const rows = (await loadAssignments(org, q.from, q.to, workerId ? { workerId } : {})).filter(
    (a) => a.shift.startUtc < q.to && a.shift.endUtc > q.from,
  );
  return { rows, org, ...q };
}

const csvCell = (v: unknown) => {
  const s = String(v ?? '');
  // Escape quotes and neutralise spreadsheet formula injection.
  const safe = /^[=+\-@]/.test(s) ? `'${s}` : s;
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

const localFmt = (d: Date | number, tz: string) => fmtRange(d, d, tz).split(' – ')[0];
const localDateOf = (iso: string, tz: string) => toLocal(new Date(iso), tz).toISODate()!;

function rowView(a: AssignmentRow, org: Org) {
  const t = toTimes(a);
  const iv = effectiveInterval(t);
  return {
    worker: a.worker.name,
    shift: a.shift.name,
    day: a.shift.localDate,
    officialStart: localFmt(a.shift.startUtc, org.tz),
    officialEnd: localFmt(a.shift.endUtc, org.tz),
    actualStart: a.actualStartUtc ? localFmt(a.actualStartUtc, org.tz) : '',
    actualEnd: a.actualEndUtc ? localFmt(a.actualEndUtc, org.tz) : '',
    hours: (minutesBetween(iv.start, iv.end) / 60).toFixed(2),
    earlyStartHours: (earlyStartMinutes(t) / 60).toFixed(2),
    status: a.status,
  };
}

reportsRouter.get(
  '/export/csv',
  ah(async (req, res) => {
    const { rows, org, from, to } = await exportRows(req);
    // Pay columns only for admins: workers exporting their own shifts never see wages.
    const isAdmin = req.user!.role === 'SUPERVISOR';
    const pay = isAdmin ? await payFor(org, from, to) : null;
    const header = ['Worker', 'Shift', 'Day', 'Official start', 'Official end', 'Actual start', 'Actual end', 'Hours', `Early start hours (${EARLY_START_LABEL})`, 'Status'];
    if (isAdmin) header.push('Hourly wage', 'Regular hours', 'Time-and-a-half hours', 'Overtime hours', 'Holiday hours', 'Earnings');
    const lines = [header.map(csvCell).join(',')];
    for (const a of rows) {
      const cells: unknown[] = Object.values(rowView(a, org));
      if (pay) {
        const p = pay.get(a.id);
        const money = (c: number | null | undefined) => (c == null ? '' : (c / 100).toFixed(2));
        cells.push(money(p?.rateCents), p?.regularHours ?? '', p?.premiumHours ?? '', p?.overtimeHours ?? '', p?.holidayHours ?? '', money(p?.cents));
      }
      lines.push(cells.map(csvCell).join(','));
    }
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
    const { rows, org } = await exportRows(req);
    const now = icsDate(new Date());
    const events = rows
      .filter((a) => a.status === 'ASSIGNED')
      .map((a) => {
        const iv = effectiveInterval(toTimes(a));
        const early = earlyStartMinutes(toTimes(a));
        const desc = `Official: ${fmtRange(a.shift.startUtc, a.shift.endUtc, org.tz)}${early ? `\nIncludes ${early / 60}h ${EARLY_START_LABEL}` : ''}`;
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
    const { rows, from, to, org } = await exportRows(req);
    const coverage = req.user!.role === 'SUPERVISOR' ? await coverageFor(org, from, to) : null;
    const doc = new PDFDocument({ size: 'LETTER', layout: 'landscape', margin: 36 });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'attachment; filename="schedule.pdf"');
    doc.pipe(res);
    doc.fontSize(16).text('Shift Schedule', { continued: false });
    doc.fontSize(10).fillColor('#333').text(`${org.organizationName} · ${fmtRange(from, to, org.tz)} (${org.tz})`);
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
      const v = rowView(a, org);
      drawRow([
        v.worker,
        v.shift,
        fmtRange(a.shift.startUtc, a.shift.endUtc, org.tz),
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
