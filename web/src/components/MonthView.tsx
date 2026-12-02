
import { DateTime } from 'luxon';
import type { Coverage, Shift } from '../types';
import { addDays, inTz, localDay, splitByLocalDay, todayLocal, weekStartOf, weekdayOrder } from '../time';
import { activeAssignments, isOpen, shiftAriaLabel } from './WeekView';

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
        const starting = shifts.filter((s) => s.localDate === d);
        // Overnight shifts that started yesterday also appear on this day.
        const continuing = shifts.filter(
          (s) => s.localDate !== d && splitByLocalDay(new Date(s.startUtc), new Date(s.endUtc)).some((p) => p.localDate === d),
        );
        const openCount = starting.filter(isOpen).length;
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
              {starting.length} shifts{openCount ? `, ${openCount} open` : ''}
            </span>
            {continuing.map((s) => (
              <button key={`c-${s.id}`} className={`chip ${isOpen(s) ? 'open' : ''}`} style={{ background: isOpen(s) ? undefined : activeAssignments(s)[0].worker.color }} onClick={() => onOpenShift(s)} aria-label={shiftAriaLabel(s) + ' (continued from previous day)'}>
                ↳ {isOpen(s) ? 'OPEN' : activeAssignments(s)[0].worker.name.split(' ')[0]} until {inTz(s.endUtc).toFormat('ha')}
              </button>
            ))}
            {starting.map((s) => (
              <button key={s.id} className={`chip ${isOpen(s) ? 'open' : ''}`} style={{ background: isOpen(s) ? undefined : activeAssignments(s)[0].worker.color }} onClick={() => onOpenShift(s)} aria-label={shiftAriaLabel(s)}>
                {inTz(s.startUtc).toFormat('ha')} {isOpen(s) ? 'OPEN' : activeAssignments(s).map((a) => a.worker.name.split(' ')[0]).join(', ')}
                {splitByLocalDay(new Date(s.startUtc), new Date(s.endUtc)).length > 1 && ' →'}
              </button>
            ))}
          </div>
        );
      })}
    </div>
  );
}
