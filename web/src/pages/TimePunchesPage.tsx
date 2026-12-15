import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { DateTime } from 'luxon';
import { api } from '../api';
import { PunchFixDialog, type FixableSession } from '../components/PunchFixDialog';
import { addDays, calendarWeekRange, currentWeekStart, fmt, fmtTime, getTz, hours, weekStartOf } from '../time';

/** One clock-in → clock-out from the worker app, as GET /api/punches returns it. */
interface PunchSession {
  /** The clock-in punch's id. */
  id: string;
  worker: { id: string; name: string; color: string };
  shift: { id: string; name: string; localDate: string; startUtc: string; endUtc: string } | null;
  clockInAt: string;
  clockOutAt: string | null;
  open: boolean;
  onBreak: boolean;
  workedMinutes: number;
  breakMinutes: number;
  /** Positive = clocked in after the shift started. */
  lateMinutes: number | null;
  /** Positive = clocked out before the shift ended. */
  leftEarlyMinutes: number | null;
  breaks: { startAt: string; endAt: string | null; minutes: number }[];
  /** Set when an admin last fixed this clock-in. */
  edit: { at: string; by: string; reason: string } | null;
}

/** Still clocked in an hour after the shift ended, or 14 hours with no shift: probably a forgotten clock-out. */
export function looksForgotten(s: Pick<PunchSession, 'open' | 'clockInAt' | 'shift'>, now = Date.now()) {
  if (!s.open) return false;
  if (s.shift) return now - Date.parse(s.shift.endUtc) > 60 * 60_000;
  return now - Date.parse(s.clockInAt) > 14 * 60 * 60_000;
}

/**
 * Small "1h 5m late" / "on time" label. Within 5 minutes counts as on time.
 * `worse` labels a positive number (highlighted), `better` a negative one.
 */
function Diff({ minutes, worse, better }: { minutes: number | null; worse: string; better: string }) {
  if (minutes == null) return <span className="muted">—</span>;
  if (Math.abs(minutes) <= 5) return <span className="muted">on time</span>;
  return minutes > 0 ? <span className="badge warn">{hours(minutes)} {worse}</span> : <span className="muted">{hours(-minutes)} {better}</span>;
}

/**
 * Admin view of what workers clocked in the Stratos Workforce app. Punches never change the
 * schedule. Admins can fix a clock-in (e.g. a forgotten clock-out) or add a missed one; each
 * fix needs a reason, which the worker sees, and is kept in the Activity log.
 */
export function TimePunchesPage() {
  const [params, setParams] = useSearchParams();
  const week = weekStartOf(params.get('week') ?? currentWeekStart());
  const range = calendarWeekRange(week);
  const q = useQuery({
    queryKey: ['punches', week],
    queryFn: () => api<{ sessions: PunchSession[] }>(`/punches?${new URLSearchParams(range)}`),
    refetchInterval: 60_000,
  });
  const sessions = q.data?.sessions ?? [];
  const workers = useQuery({ queryKey: ['workers'], queryFn: () => api<{ id: string; name: string }[]>('/workers') });
  // null = closed; { session: null } = adding a clock-in.
  const [fixing, setFixing] = useState<{ session: FixableSession | null; suggestedClockOut?: string | null } | null>(null);
  const forgotten = sessions.filter((s) => looksForgotten(s)).length;
  return (
    <>
      <div className="toolbar">
        <h1 style={{ margin: 0, marginRight: 'auto' }}>Time punches · week of {DateTime.fromISO(week).toFormat('LLL d')}</h1>
        <button className="secondary" onClick={() => setParams({ week: addDays(week, -7) })}>← Prev</button>
        <button className="secondary" onClick={() => setParams({ week: addDays(week, 7) })}>Next →</button>
        <button onClick={() => setFixing({ session: null })}>Add a clock-in</button>
      </div>
      <p className="muted">
        Clock-ins from the worker app. These don’t change the schedule. Times are {getTz().replace(/_/g, ' ')}. Use Fix to correct a
        clock-in or add a forgotten clock-out; the worker is told why.
      </p>
      {forgotten > 0 && (
        <p className="issue" role="status">
          {forgotten === 1 ? '1 worker looks' : `${forgotten} workers look`} like they forgot to clock out. Use “Add clock-out” below.
        </p>
      )}
      {q.isLoading && <p role="status">Loading…</p>}
      {q.isSuccess && sessions.length === 0 && <p>No one clocked in this week.</p>}
      {sessions.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead>
              <tr><th>Worker</th><th>Shift</th><th>Clocked in</th><th>Clocked out</th><th>Worked</th><th>Breaks</th><th><span className="sr-only">Actions</span></th></tr>
            </thead>
            <tbody>
              {sessions.map((s) => (
                <tr key={s.id}>
                  <td>
                    <span style={{ display: 'inline-block', width: 10, height: 10, borderRadius: 3, background: s.worker.color }} aria-hidden /> {s.worker.name}
                    {s.edit && (
                      <>
                        <br />
                        <span className="muted" title={`${fmt(s.edit.at)}: ${s.edit.reason}`}>Fixed by {s.edit.by}: “{s.edit.reason}”</span>
                      </>
                    )}
                  </td>
                  <td>
                    {s.shift ? (
                      <>{s.shift.name}<br /><span className="muted">{fmt(s.shift.startUtc)} – {fmtTime(s.shift.endUtc)}</span></>
                    ) : (
                      <span className="badge">No scheduled shift</span>
                    )}
                  </td>
                  <td>{fmt(s.clockInAt)}<br /><Diff minutes={s.lateMinutes} worse="late" better="early" /></td>
                  <td>
                    {s.open ? (
                      looksForgotten(s) ? (
                        <span className="badge warn">Forgot to clock out?</span>
                      ) : (
                        <span className="badge">{s.onBreak ? 'On break' : 'Still clocked in'}</span>
                      )
                    ) : (
                      <>{fmt(s.clockOutAt!)}<br /><Diff minutes={s.leftEarlyMinutes} worse="early" better="late" /></>
                    )}
                  </td>
                  <td>{hours(s.workedMinutes)}</td>
                  <td>{s.breakMinutes ? hours(s.breakMinutes) : '—'}</td>
                  <td>
                    {looksForgotten(s) ? (
                      <button className="small" onClick={() => setFixing({ session: s, suggestedClockOut: s.shift?.endUtc ?? null })}>
                        Add clock-out
                      </button>
                    ) : (
                      <button className="secondary small" onClick={() => setFixing({ session: s })} aria-label={`Fix ${s.worker.name}’s clock-in on ${fmt(s.clockInAt)}`}>
                        Fix
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {fixing && (
        <PunchFixDialog
          session={fixing.session}
          suggestedClockOut={fixing.suggestedClockOut}
          workers={workers.data ?? []}
          onClose={() => setFixing(null)}
        />
      )}
    </>
  );
}
