import { addDays, splitByLocalDay, weekStartMonday } from '@shift/core';
import { DateTime } from 'luxon';
import type { Coverage, Shift } from '../types';
import { SITE_TZ, todayLocal } from '../time';
import { activeAssignments, isOpen, shiftAriaLabel } from './WeekView';

interface Props {
  month: string; // YYYY-MM-01
  shifts: Shift[];
  coverage?: Coverage;
  onOpenShift: (s: Shift) => void;
  onOpenWeek: (monday: string) => void;
}

/** Calendar range shown for a month: Monday before the 1st through Sunday after the last day. */
export function monthGridRange(month: string) {
  const first = DateTime.fromISO(month, { zone: SITE_TZ }).startOf('month');
  const start = weekStartMonday(first.toISODate()!, SITE_TZ);
  const lastMonday = weekStartMonday(first.endOf('month').toISODate()!, SITE_TZ);
  const end = addDays(lastMonday, 7);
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
      {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => (
        <div key={d} className="dow" role="columnheader">{d}</div>
      ))}
      {days.map((d) => {
        const dt = DateTime.fromISO(d, { zone: SITE_TZ });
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
            <button className="secondary small" onClick={() => onOpenWeek(weekStartMonday(d, SITE_TZ))} aria-label={`Open week of ${dt.toFormat('LLL d')}`}>
              <span className="date">{dt.day}</span>
              {d === today && <span className="sr-only"> (today)</span>}
            </button>
            {gapDays.has(d) && <span className="badge danger" style={{ marginLeft: 4 }}>GAP</span>}
            <span className="count">
              {starting.length} shifts{openCount ? `, ${openCount} open` : ''}
            </span>
            {continuing.map((s) => (
              <button key={`c-${s.id}`} className={`chip ${isOpen(s) ? 'open' : ''}`} style={{ background: isOpen(s) ? undefined : activeAssignments(s)[0].worker.color }} onClick={() => onOpenShift(s)} aria-label={shiftAriaLabel(s) + ' (continued from previous day)'}>
                ↳ {isOpen(s) ? 'OPEN' : activeAssignments(s)[0].worker.name.split(' ')[0]} until {DateTime.fromISO(s.endUtc, { zone: SITE_TZ }).toFormat('ha')}
              </button>
            ))}
            {starting.map((s) => (
              <button key={s.id} className={`chip ${isOpen(s) ? 'open' : ''}`} style={{ background: isOpen(s) ? undefined : activeAssignments(s)[0].worker.color }} onClick={() => onOpenShift(s)} aria-label={shiftAriaLabel(s)}>
                {DateTime.fromISO(s.startUtc, { zone: SITE_TZ }).toFormat('ha')} {isOpen(s) ? 'OPEN' : activeAssignments(s).map((a) => a.worker.name.split(' ')[0]).join(', ')}
                {splitByLocalDay(new Date(s.startUtc), new Date(s.endUtc)).length > 1 && ' →'}
              </button>
            ))}
          </div>
        );
      })}
    </div>
  );
}
