
import { groupShiftBlocks, rowNames, type BlockRow, type ShiftBlock } from '@shift/core';
import { DateTime } from 'luxon';
import type { Coverage, Shift } from '../types';
import { addDays, inTz, localDay, splitByLocalDay, todayLocal, weekStartOf, weekdayOrder, fmtRange } from '../time';

interface Props {
  month: string; // YYYY-MM-01
  shifts: Shift[];
  coverage?: Coverage;
  onOpenShift: (s: Shift) => void;
  onOpenWeek: (firstDay: string) => void;
}

/** Calendar range shown for a month: whole business weeks, from the week holding the 1st to the week holding the last day. */
export function monthGridRange(month: string) {
  const first = localDay(month).startOf('month');
  const start = weekStartOf(first.toISODate()!);
  const lastWeek = weekStartOf(first.endOf('month').toISODate()!);
  const end = addDays(lastWeek, 7);
  return { start, end };
}

export function MonthView({ month, shifts, coverage, onOpenShift, onOpenWeek }: Props) {
  const { start, end } = monthGridRange(month);
  const blocks = groupShiftBlocks(shifts);
  const everyone = blocks.flatMap((b) => b.rows);
  const days: string[] = [];
  for (let d = start; d < end; d = addDays(d, 1)) days.push(d);
  const monthNum = DateTime.fromISO(month).month;
  const today = todayLocal();
  const gapDays = new Set((coverage?.gaps ?? []).flatMap((g) => splitByLocalDay(g.start, g.end).map((p) => p.localDate)));

  return (
    <div className="month-grid" role="grid" aria-label={DateTime.fromISO(month).toFormat('LLLL yyyy')}>
      {weekdayOrder().map((d) => (
        <div key={d} className="dow" role="columnheader">{DateTime.fromObject({ weekday: d as 1 }).toFormat('ccc')}</div>
      ))}
      {days.map((d) => {
        const dt = localDay(d);
        const starting = blocks.filter((b) => blockDay(b) === d);
        // Overnight shifts that started yesterday also appear on this day.
        const continuing = blocks.filter(
          (b) => blockDay(b) !== d && splitByLocalDay(b.start, b.end).some((p) => p.localDate === d),
        );
        const shiftCount = starting.reduce((n, b) => n + b.shifts.length, 0);
        const openCount = starting.reduce((n, b) => n + b.rows.filter((r) => r.kind === 'open').length, 0);
        return (
          <div
            key={d}
            role="gridcell"
            className={`month-cell ${dt.month !== monthNum ? 'other' : ''} ${gapDays.has(d) ? 'has-gap' : ''}`}
          >
            <button className="secondary small" onClick={() => onOpenWeek(weekStartOf(d))} aria-label={`Open week of ${dt.toFormat('LLL d')}`}>
              <span className="date">{dt.day}</span>
              {d === today && <span className="sr-only"> (today)</span>}
            </button>
            {gapDays.has(d) && <span className="badge danger" style={{ marginLeft: 4 }}>GAP</span>}
            <span className="count">
              {shiftCount} shifts{openCount ? `, ${openCount} open` : ''}
            </span>
            {continuing.map((b) => (
              <MonthBlock key={`c-${b.key}`} block={b} everyone={everyone} time={`↳ to ${inTz(b.end).toFormat('ha')}`} onOpenShift={onOpenShift} />
            ))}
            {starting.map((b) => (
              <MonthBlock key={b.key} block={b} everyone={everyone} time={inTz(b.start).toFormat('ha')} overnight={splitByLocalDay(b.start, b.end).length > 1} onOpenShift={onOpenShift} />
            ))}
          </div>
        );
      })}
    </div>
  );
}

/** The local day a block starts on. */
const blockDay = (b: ShiftBlock<Shift>) => inTz(b.start).toISODate()!;
const hasCallout = (b: ShiftBlock<Shift>) => b.shifts.some((s) => s.assignments.some((a) => a.status === 'CALLED_OUT'));

/** "Mon 9:00 AM – 5:00 PM: Maria (Cashier), 1 open (Stocker)" for screen readers and tooltips. */
function blockLabel(b: ShiftBlock<Shift>) {
  const who = b.rows.map((r) => (r.kind === 'person' ? `${r.name} (${r.job})` : `${r.spots} open (${r.job})`));
  return `${fmtRange(b.start, b.end)}: ${who.join(', ')}${hasCallout(b) ? ', call-out' : ''}`;
}

/** One block of time: its start, then each person on their own color. */
function MonthBlock({ block, everyone, time, overnight, onOpenShift }: { block: ShiftBlock<Shift>; everyone: BlockRow[]; time: string; overnight?: boolean; onOpenShift: (s: Shift) => void }) {
  const names = rowNames(block.rows, everyone);
  return (
    <div className="month-block" role="group" aria-label={blockLabel(block)} title={blockLabel(block)}>
      <span className="month-time">{time}{overnight && ' →'}</span>
      {block.rows.map((r, i) => (
        <button
          key={r.key}
          className={`chip ${r.kind === 'open' ? 'open' : ''}`}
          style={r.kind === 'person' ? { background: r.color } : undefined}
          onClick={() => onOpenShift(block.shifts.find((s) => s.id === r.shiftId)!)}
          aria-label={`${r.kind === 'person' ? r.name : `OPEN, ${r.spots} to fill`}, ${r.job}, ${time}`}
        >
          {names[i]}
        </button>
      ))}
    </div>
  );
}
