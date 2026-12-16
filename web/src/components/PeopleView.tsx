import { useMemo } from 'react';
import { peopleWeek, type PeopleCell } from '@shift/core';
import type { Shift, Worker } from '../types';
import { fmtTime, getTz, getWeekStart, localDay, todayLocal } from '../time';

interface Props {
  weekStart: string;
  shifts: Shift[];
  workers: Worker[];
  overtimeWeeklyHours: number;
  onOpenShift: (shiftId: string) => void;
}

const hoursText = (h: number) => `${Number.isInteger(h) ? h : h.toFixed(1)}h`;

function CellButton({ c, onOpen }: { c: PeopleCell; onOpen: () => void }) {
  const flags = [c.calledOut && 'called out', c.doubleBooked && 'double-booked', c.duringTimeOff && 'during time off'].filter(Boolean) as string[];
  const cls = ['people-shift', c.calledOut ? 'called-out' : '', c.doubleBooked || c.duringTimeOff ? 'problem' : ''].join(' ');
  return (
    <button className={cls} onClick={onOpen} title={flags.length ? flags.join(', ') : undefined}>
      <span className="people-shift-name">{c.name}</span>
      <span>{fmtTime(new Date(c.startUtc).toISOString())}–{fmtTime(new Date(c.endUtc).toISOString())}</span>
      {flags.length > 0 && <span className="people-flag">{flags.join(', ')}</span>}
    </button>
  );
}

/**
 * Schedule by person: one row per worker, one column per day of the week. Shows each
 * worker's shifts, approved time off and paid hours, flags overtime, going over the worker's
 * own weekly maximum, double-bookings and shifts during time off, and lists open spots in a
 * row of their own. Click a shift to open it.
 */
export function PeopleView({ weekStart, shifts, workers, overtimeWeeklyHours, onOpenShift }: Props) {
  const week = useMemo(
    () =>
      peopleWeek(
        weekStart,
        shifts,
        workers.map((w) => ({ id: w.id, name: w.name, color: w.color, active: w.active, maxWeeklyHours: w.maxWeeklyHours, timeOff: w.timeOff })),
        { tz: getTz(), weekStartsOn: getWeekStart(), overtimeWeeklyHours },
      ),
    [weekStart, shifts, workers, overtimeWeeklyHours],
  );
  const today = todayLocal();
  const offConflict = (r: (typeof week.rows)[number]) => r.days.some((d) => d.shifts.some((c) => c.duringTimeOff));
  const flagged = week.rows.filter((r) => r.overtime || r.overMax || r.doubleBookings > 0 || offConflict(r)).length;
  const unscheduled = week.rows.filter((r) => r.unscheduled && !r.days.every((d) => d.timeOff)).length;

  return (
    <>
      <p className="muted">
        {week.rows.length} worker{week.rows.length === 1 ? '' : 's'} · {flagged > 0 ? `${flagged} flagged` : 'none flagged'} · {unscheduled} with no shifts · {week.openSpots} open spot
        {week.openSpots === 1 ? '' : 's'}. Overtime is over {overtimeWeeklyHours}h paid hours this week (Settings).
      </p>
      <div className="table-wrap">
        <table className="people-grid">
          <caption className="sr-only">Shifts by person for the week of {localDay(weekStart).toFormat('LLL d')}</caption>
          <thead>
            <tr>
              <th scope="col">Worker</th>
              {week.dates.map((d) => (
                <th key={d} scope="col" className={d === today ? 'today' : undefined}>
                  {localDay(d).toFormat('ccc')}
                  <br />
                  <span className="muted">{localDay(d).toFormat('LLL d')}</span>
                </th>
              ))}
              <th scope="col">Hours</th>
            </tr>
          </thead>
          <tbody>
            {week.openSpots > 0 && (
              <tr className="open-row">
                <th scope="row">Open spots</th>
                {week.openShifts.map((d) => (
                  <td key={d.date}>
                    {d.shifts.map((c) => (
                      <button key={c.shiftId} className="people-shift open" onClick={() => onOpenShift(c.shiftId)}>
                        <span className="people-shift-name">{c.name}</span>
                        <span>{fmtTime(new Date(c.startUtc).toISOString())}–{fmtTime(new Date(c.endUtc).toISOString())}</span>
                        <span className="people-flag">{c.open} of {c.headcount} open</span>
                      </button>
                    ))}
                  </td>
                ))}
                <td>{week.openSpots}</td>
              </tr>
            )}
            {week.rows.map((r) => (
              <tr key={r.worker.id} className={r.unscheduled ? 'unscheduled' : undefined}>
                <th scope="row">
                  <span className="dot" style={{ background: r.worker.color }} aria-hidden /> {r.worker.name}
                  {!r.worker.active && <span className="muted"> (inactive)</span>}
                </th>
                {r.days.map((d) => (
                  <td key={d.date} className={d.timeOff ? 'time-off' : undefined}>
                    {d.timeOff && <span className="badge">Time off</span>}
                    {d.shifts.map((c) => (
                      <CellButton key={c.assignmentId} c={c} onOpen={() => onOpenShift(c.shiftId)} />
                    ))}
                  </td>
                ))}
                <td className="people-hours">
                  <strong>{hoursText(r.hours)}</strong>
                  {r.worker.maxWeeklyHours > 0 && <span className="muted"> / {r.worker.maxWeeklyHours}h max</span>}
                  {r.overtime && <><br /><span className="badge danger">Overtime</span></>}
                  {r.overMax && <><br /><span className="badge warn">Over max</span></>}
                  {r.doubleBookings > 0 && <><br /><span className="badge danger">Double-booked</span></>}
                  {offConflict(r) && <><br /><span className="badge danger">Works during time off</span></>}
                  {r.unscheduled && !r.days.every((d) => d.timeOff) && <><br /><span className="badge warn">No shifts</span></>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
