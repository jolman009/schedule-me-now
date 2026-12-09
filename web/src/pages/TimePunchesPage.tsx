import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { DateTime } from 'luxon';
import { api } from '../api';
import { addDays, calendarWeekRange, currentWeekStart, fmt, fmtTime, getTz, hours, weekStartOf } from '../time';

/** One clock-in → clock-out from the worker app, as GET /api/punches returns it. */
interface PunchSession {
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
 * Admin view of what workers clocked in the Stratos Workforce app. Read-only: punches never
 * change the schedule. Compare them with the shift times here.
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
  return (
    <>
      <div className="toolbar">
        <h1 style={{ margin: 0, marginRight: 'auto' }}>Time punches · week of {DateTime.fromISO(week).toFormat('LLL d')}</h1>
        <button className="secondary" onClick={() => setParams({ week: addDays(week, -7) })}>← Prev</button>
        <button className="secondary" onClick={() => setParams({ week: addDays(week, 7) })}>Next →</button>
      </div>
      <p className="muted">
        Clock-ins from the worker app. These don’t change the schedule. Times are {getTz().replace(/_/g, ' ')}.
      </p>
      {q.isLoading && <p role="status">Loading…</p>}
      {q.isSuccess && sessions.length === 0 && <p>No one clocked in this week.</p>}
      {sessions.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead>
              <tr><th>Worker</th><th>Shift</th><th>Clocked in</th><th>Clocked out</th><th>Worked</th><th>Breaks</th></tr>
            </thead>
            <tbody>
              {sessions.map((s) => (
                <tr key={`${s.worker.id}-${s.clockInAt}`}>
                  <td><span style={{ display: 'inline-block', width: 10, height: 10, borderRadius: 3, background: s.worker.color }} aria-hidden /> {s.worker.name}</td>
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
                      <span className="badge">{s.onBreak ? 'On break' : 'Still clocked in'}</span>
                    ) : (
                      <>{fmt(s.clockOutAt!)}<br /><Diff minutes={s.leftEarlyMinutes} worse="early" better="late" /></>
                    )}
                  </td>
                  <td>{hours(s.workedMinutes)}</td>
                  <td>{s.breakMinutes ? hours(s.breakMinutes) : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
