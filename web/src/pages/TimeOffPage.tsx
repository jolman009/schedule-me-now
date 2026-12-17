import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { DateTime } from 'luxon';
import { api } from '../api';
import { fmt, fmtTime } from '../time';
import { HistoryButton } from '../components/History';
import { Link } from 'react-router-dom';
import { useStackLabels } from '../components/stackTable';

type Status = 'PENDING' | 'APPROVED' | 'DENIED' | 'CANCELLED';

/** One time-off request from the worker app, as GET /api/time-off returns it. */
interface TimeOffRequest {
  id: string;
  type: 'VACATION' | 'SICK' | 'PERSONAL' | 'BEREAVEMENT' | 'OTHER';
  status: Status;
  startDate: string;
  endDate: string;
  notes: string;
  createdAt: string;
  decidedAt: string | null;
  decidedBy: string | null;
  decisionNote: string;
  cancelledAt: string | null;
  worker: { id: string; name: string; color: string };
  /** The worker's own shifts during the time off. Approving doesn't remove them. */
  conflicts: { assignmentId: string; id: string; name: string; startUtc: string; endUtc: string }[];
  /** Time-off rules this request breaks (pending only). Approving is still allowed. */
  warnings: { code: string; message: string }[];
  /** The worker's balance for this type in the year the request starts, when the type has an allowance. */
  balance: Balance & { year: number } | null;
}

interface Balance {
  type: TimeOffRequest['type'];
  allowance: number | null;
  used: number;
  pending: number;
  left: number | null;
}

interface Balances {
  year: number;
  types: TimeOffRequest['type'][];
  countDays: 'all' | 'weekdays';
  workers: { worker: { id: string; name: string; color: string }; balances: Balance[] }[];
}

const TYPE: Record<TimeOffRequest['type'], string> = {
  VACATION: 'Vacation',
  SICK: 'Sick',
  PERSONAL: 'Personal',
  BEREAVEMENT: 'Bereavement',
  OTHER: 'Other',
};

const BADGE: Record<Status, string> = { PENDING: 'badge warn', APPROVED: 'badge ok', DENIED: 'badge danger', CANCELLED: 'badge' };

const leftText = (left: number) => (left < 0 ? `${-left} over` : `${left} left`);

function dates(r: TimeOffRequest) {
  const s = DateTime.fromISO(r.startDate);
  const e = DateTime.fromISO(r.endDate);
  const days = e.diff(s, 'days').days + 1;
  const range = r.startDate === r.endDate ? s.toFormat('ccc LLL d') : `${s.toFormat('ccc LLL d')} – ${e.toFormat('ccc LLL d')}`;
  return `${range} (${days} day${days === 1 ? '' : 's'})`;
}

/**
 * Time off workers asked for in the Stratos Workforce app. A request doesn't affect the
 * schedule until it's approved; then the worker is unavailable on those days, like time off
 * added on the Workers page.
 */
export function TimeOffPage() {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['time-off'],
    queryFn: () => api<{ requests: TimeOffRequest[]; pending: number }>('/time-off'),
    refetchInterval: 60_000,
  });
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [notes, setNotes] = useState<Record<string, string>>({});

  const decide = async (r: TimeOffRequest, decision: 'approve' | 'deny') => {
    setBusy(r.id);
    setError('');
    try {
      await api(`/time-off/${r.id}/${decision}`, { method: 'POST', json: { note: notes[r.id] ?? '' } });
      await qc.invalidateQueries({ queryKey: ['time-off'] });
      void qc.invalidateQueries({ queryKey: ['attention'] });
      void qc.invalidateQueries({ queryKey: ['audit'] });
      // Approved time off changes who can be put on a shift.
      if (decision === 'approve') void qc.invalidateQueries({ queryKey: ['workers'] });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save the decision.');
    } finally {
      setBusy(null);
    }
  };

  const requests = q.data?.requests ?? [];
  const pending = requests.filter((r) => r.status === 'PENDING');
  const decided = requests.filter((r) => r.status !== 'PENDING');
  const decidedRef = useStackLabels();

  return (
    <>
      <h1>Time off requests</h1>
      <p className="muted">
        Requests from the worker app. A request doesn’t change the schedule until you approve it. Approving doesn’t remove the worker from
        shifts they already have, so reassign any listed below.
      </p>
      {error && <p className="issue error" role="alert">{error}</p>}
      {q.isLoading && <p role="status">Loading…</p>}
      {q.isError && <p className="issue error" role="alert">{(q.error as Error).message}</p>}

      <h2>Waiting for you {pending.length > 0 && <span className="badge warn">{pending.length}</span>}</h2>
      {q.isSuccess && pending.length === 0 && <p>No requests waiting.</p>}
      {pending.map((r) => (
        <div key={r.id} className="card" style={{ marginBottom: 12 }}>
          <p style={{ margin: 0 }}>
            <span style={{ display: 'inline-block', width: 10, height: 10, borderRadius: 3, background: r.worker.color }} aria-hidden />{' '}
            <strong>{r.worker.name}</strong> · {TYPE[r.type]} · {dates(r)}
          </p>
          <p className="muted" style={{ margin: '4px 0' }}>Asked {fmt(r.createdAt)}{r.notes ? ` · “${r.notes}”` : ''}</p>
          {r.balance && (
            <p style={{ margin: '4px 0' }}>
              {TYPE[r.type]} {r.balance.year}: {r.balance.used} used, {r.balance.pending} waiting (including this),{' '}
              {leftText(r.balance.left ?? 0)} of {r.balance.allowance}
            </p>
          )}
          {r.warnings.map((w) => (
            <p key={w.code + w.message} className="issue warning">{w.message}</p>
          ))}
          {r.conflicts.length > 0 && (
            <p className="issue warning">
              Scheduled during this time:{' '}
              {r.conflicts.map((c) => `${c.name} ${fmt(c.startUtc)}–${fmtTime(c.endUtc)}`).join('; ')}
            </p>
          )}
          <div className="toolbar" style={{ marginTop: 8 }}>
            <label style={{ flex: 1 }}>
              <span className="sr-only">Note to {r.worker.name} (optional)</span>
              <input
                placeholder="Note to the worker (optional)"
                value={notes[r.id] ?? ''}
                maxLength={500}
                onChange={(e) => setNotes((n) => ({ ...n, [r.id]: e.target.value }))}
                style={{ width: '100%' }}
              />
            </label>
            <button disabled={busy === r.id} onClick={() => void decide(r, 'approve')}>Approve</button>
            <button className="secondary" disabled={busy === r.id} onClick={() => void decide(r, 'deny')}>Deny</button>
            <HistoryButton entityType="TimeOff" entityId={r.id} label={`${r.worker.name}’s time off`} />
          </div>
        </div>
      ))}

      <BalancesTable />

      {decided.length > 0 && (
        <>
          <h2>Recent decisions</h2>
          <div className="table-wrap">
            <table className="stack" ref={decidedRef}>
              <thead>
                <tr><th>Worker</th><th>Type</th><th>Dates</th><th>Status</th><th>Decided</th><th><span className="sr-only">History</span></th></tr>
              </thead>
              <tbody>
                {decided.map((r) => (
                  <tr key={r.id}>
                    <td>{r.worker.name}</td>
                    <td>{TYPE[r.type]}</td>
                    <td>{dates(r)}</td>
                    <td><span className={BADGE[r.status]}>{r.status.toLowerCase()}</span></td>
                    <td>
                      {r.status === 'CANCELLED' ? (
                        <span className="muted">Cancelled by the worker{r.cancelledAt ? `, ${fmt(r.cancelledAt)}` : ''}</span>
                      ) : (
                        <>
                          {r.decidedBy}, {r.decidedAt ? fmt(r.decidedAt) : ''}
                          {r.decisionNote && <><br /><span className="muted">“{r.decisionNote}”</span></>}
                        </>
                      )}
                    </td>
                    <td><HistoryButton entityType="TimeOff" entityId={r.id} label={`${r.worker.name}’s time off`} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </>
  );
}

/** Every active worker's days for the types that have a yearly allowance (set in Settings). */
function BalancesTable() {
  const [year, setYear] = useState(DateTime.now().year);
  const q = useQuery({ queryKey: ['time-off', 'balances', year], queryFn: () => api<Balances>(`/time-off/balances?year=${year}`) });
  if (!q.data) return null;
  const { types, workers, countDays } = q.data;
  return (
    <>
      <div className="toolbar" style={{ marginTop: 24 }}>
        <h2 style={{ margin: 0, marginRight: 'auto' }}>Balances {year}</h2>
        <div className="period-nav" role="group" aria-label="Year">
          <button className="secondary" onClick={() => setYear(year - 1)} aria-label="Previous year">‹</button>
          <button className="secondary" onClick={() => setYear(DateTime.now().year)} aria-pressed={year === DateTime.now().year}>This year</button>
          <button className="secondary" onClick={() => setYear(year + 1)} aria-label="Next year">›</button>
        </div>
      </div>
      {types.length === 0 ? (
        <p className="muted">
          No yearly allowances are set. Add them under <Link to="/settings">Settings, Time-off rules</Link> to see what each person has left.
        </p>
      ) : (
        <>
          <p className="muted">
            Days used (approved), waiting for a decision, and left, per person. {countDays === 'weekdays' ? 'Only Monday to Friday counts.' : 'Every day counts, weekends included.'}
          </p>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Worker</th>
                  {types.map((t) => <th key={t}>{TYPE[t]}</th>)}
                </tr>
              </thead>
              <tbody>
                {workers.map(({ worker, balances }) => (
                  <tr key={worker.id}>
                    <td>{worker.name}</td>
                    {types.map((t) => {
                      const b = balances.find((x) => x.type === t)!;
                      const over = (b.left ?? 0) < 0;
                      return (
                        <td key={t}>
                          <strong className={over ? 'text-danger' : undefined}>{leftText(b.left ?? 0)}</strong> of {b.allowance}
                          <br />
                          <span className="muted">{b.used} used{b.pending ? `, ${b.pending} waiting` : ''}</span>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </>
  );
}
