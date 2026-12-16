import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import { fmt, fmtRange } from '../time';
import { HistoryButton } from '../components/History';

type Status = 'WAITING_FOR_COWORKER' | 'PENDING' | 'APPROVED' | 'DENIED' | 'DECLINED' | 'CANCELLED';

interface ShiftInfo {
  id: string;
  name: string;
  localDate: string;
  startUtc: string;
  endUtc: string;
}

interface Person {
  id: string;
  name: string;
  color: string;
}

/** One pickup or swap request from the worker app, as GET /api/shift-requests returns it. */
interface ShiftRequest {
  id: string;
  type: 'PICKUP' | 'SWAP';
  status: Status;
  requester: Person;
  /** The shift the requester gets: the open shift, or the coworker's shift. */
  shift: ShiftInfo;
  /** Swap only: the requester's own shift they give away. */
  giveShift?: ShiftInfo | null;
  coworker: Person | null;
  note: string;
  createdAt: string;
  decidedAt: string | null;
  decidedBy: string | null;
  decisionNote: string;
}

const BADGE: Record<Status, string> = {
  WAITING_FOR_COWORKER: 'badge',
  PENDING: 'badge warn',
  APPROVED: 'badge ok',
  DENIED: 'badge danger',
  DECLINED: 'badge',
  CANCELLED: 'badge',
};
const STATUS_TEXT: Record<Status, string> = {
  WAITING_FOR_COWORKER: 'waiting for coworker',
  PENDING: 'pending',
  APPROVED: 'approved',
  DENIED: 'denied',
  DECLINED: 'declined by coworker',
  CANCELLED: 'cancelled',
};

const shiftText = (s: ShiftInfo | null | undefined) => (s ? `${s.name}, ${fmtRange(new Date(s.startUtc), new Date(s.endUtc))}` : 'a shift that was removed');

const Dot = ({ color }: { color: string }) => (
  <span style={{ display: 'inline-block', width: 10, height: 10, borderRadius: 3, background: color }} aria-hidden />
);

function describe(r: ShiftRequest) {
  return r.type === 'PICKUP'
    ? `wants to pick up ${shiftText(r.shift)}`
    : `wants to swap their ${shiftText(r.giveShift)} for ${r.coworker?.name ?? 'a coworker'}’s ${shiftText(r.shift)}`;
}

/**
 * Pickups and swaps workers asked for in the Stratos Workforce app. Nothing on the schedule
 * changes until you approve; approving runs the same checks as editing the schedule yourself.
 * A swap shows up here once the coworker has accepted it. Call-outs don't need approval:
 * they show on the schedule straight away.
 */
export function ShiftRequestsPage() {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['shift-requests'],
    queryFn: () => api<{ requests: ShiftRequest[]; pending: number }>('/shift-requests'),
    refetchInterval: 60_000,
  });
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [notes, setNotes] = useState<Record<string, string>>({});

  const decide = async (r: ShiftRequest, decision: 'approve' | 'deny') => {
    setBusy(r.id);
    setError('');
    try {
      await api(`/shift-requests/${r.id}/${decision}`, { method: 'POST', json: { note: notes[r.id] ?? '' } });
      await qc.invalidateQueries({ queryKey: ['shift-requests'] });
      void qc.invalidateQueries({ queryKey: ['attention'] });
      void qc.invalidateQueries({ queryKey: ['audit'] });
      // An approval changes who works which shift.
      if (decision === 'approve') {
        void qc.invalidateQueries({ queryKey: ['shifts'] });
        void qc.invalidateQueries({ queryKey: ['coverage'] });
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save the decision.');
    } finally {
      setBusy(null);
    }
  };

  const requests = q.data?.requests ?? [];
  const pending = requests.filter((r) => r.status === 'PENDING');
  const waiting = requests.filter((r) => r.status === 'WAITING_FOR_COWORKER');
  const done = requests.filter((r) => r.status !== 'PENDING' && r.status !== 'WAITING_FOR_COWORKER');

  return (
    <>
      <h1>Shift requests</h1>
      <p className="muted">
        Pickups and swaps from the worker app. Nothing on the schedule changes until you approve. A swap shows here once the coworker has
        accepted it. Call-outs don’t need approval: they appear on the schedule straight away.
      </p>
      {error && <p className="issue error" role="alert">{error}</p>}
      {q.isLoading && <p role="status">Loading…</p>}
      {q.isError && <p className="issue error" role="alert">{(q.error as Error).message}</p>}

      <h2>Waiting for you {pending.length > 0 && <span className="badge warn">{pending.length}</span>}</h2>
      {q.isSuccess && pending.length === 0 && <p>No requests waiting.</p>}
      {pending.map((r) => (
        <div key={r.id} className="card" style={{ marginBottom: 12 }}>
          <p style={{ margin: 0 }}>
            <span className="badge">{r.type === 'PICKUP' ? 'Pickup' : 'Swap'}</span> <Dot color={r.requester.color} /> <strong>{r.requester.name}</strong> {describe(r)}
          </p>
          <p className="muted" style={{ margin: '4px 0' }}>
            Asked {fmt(r.createdAt)}
            {r.type === 'SWAP' && r.coworker ? ` · ${r.coworker.name} agreed` : ''}
            {r.note ? ` · “${r.note}”` : ''}
          </p>
          <div className="toolbar" style={{ marginTop: 8 }}>
            <label style={{ flex: 1 }}>
              <span className="sr-only">Note to {r.requester.name} (optional)</span>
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
            <HistoryButton entityType="ShiftRequest" entityId={r.id} label={`${r.requester.name}’s ${r.type === 'PICKUP' ? 'pickup' : 'swap'} request`} />
          </div>
        </div>
      ))}

      {waiting.length > 0 && (
        <>
          <h2>Waiting for a coworker</h2>
          <ul>
            {waiting.map((r) => (
              <li key={r.id}>
                <strong>{r.requester.name}</strong> {describe(r)} <span className="muted">(asked {fmt(r.createdAt)})</span>{' '}
                <HistoryButton entityType="ShiftRequest" entityId={r.id} label={`${r.requester.name}’s swap request`} />
              </li>
            ))}
          </ul>
        </>
      )}

      {done.length > 0 && (
        <>
          <h2>Recent</h2>
          <div className="table-wrap">
            <table>
              <thead>
                <tr><th>Worker</th><th>Request</th><th>Status</th><th>Decided</th><th><span className="sr-only">History</span></th></tr>
              </thead>
              <tbody>
                {done.map((r) => (
                  <tr key={r.id}>
                    <td>{r.requester.name}</td>
                    <td>{r.type === 'PICKUP' ? 'Pick up' : 'Swap'}: {r.type === 'PICKUP' ? shiftText(r.shift) : `${shiftText(r.giveShift)} ↔ ${r.coworker?.name ?? ''} ${shiftText(r.shift)}`}</td>
                    <td><span className={BADGE[r.status]}>{STATUS_TEXT[r.status]}</span></td>
                    <td>
                      {r.decidedBy ? `${r.decidedBy}, ${r.decidedAt ? fmt(r.decidedAt) : ''}` : <span className="muted">—</span>}
                      {r.decisionNote && <><br /><span className="muted">“{r.decisionNote}”</span></>}
                    </td>
                    <td><HistoryButton entityType="ShiftRequest" entityId={r.id} label={`${r.requester.name}’s ${r.type === 'PICKUP' ? 'pickup' : 'swap'} request`} /></td>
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
