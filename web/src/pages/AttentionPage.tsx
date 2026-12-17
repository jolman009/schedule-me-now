import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { DateTime } from 'luxon';
import { api } from '../api';
import { AiSummary } from '../components/AiHelp';
import { PunchFixDialog, type FixableSession } from '../components/PunchFixDialog';
import { fmt, fmtTime } from '../time';

type Person = { id: string; name: string; color: string };
type ShiftInfo = { id: string; name: string; localDate: string; startUtc: string; endUtc: string };

/** GET /api/attention: everything waiting for an admin. */
export interface Attention {
  /** The menu badge: time off + shift requests + forgotten clock-outs. */
  count: number;
  counts: { timeOff: number; shiftRequests: number; clockOuts: number; openShifts: number };
  timeOff: { id: string; worker: Person; type: string; startDate: string; endDate: string; notes: string; createdAt: string; conflicts: number; warnings?: { code: string; message: string }[] }[];
  shiftRequests: {
    id: string;
    type: 'PICKUP' | 'SWAP';
    requester: Person;
    coworker: Person | null;
    shift: ShiftInfo;
    giveShift?: ShiftInfo | null;
    note: string;
    createdAt: string;
  }[];
  clockOuts: { id: string; worker: Person; shift: ShiftInfo | null; clockInAt: string; breaks: { startAt: string; endAt: string | null }[] }[];
  openShifts: (ShiftInfo & { headcount: number; filled: number; pickupRequests: number })[];
  checkedAt: string;
}

export const ATTENTION_KEY = ['attention'] as const;

/** Shared by the menu badge and the page, so both show the same numbers. Refreshes every minute. */
export function useAttention() {
  return useQuery({ queryKey: ATTENTION_KEY, queryFn: () => api<Attention>('/attention'), refetchInterval: 60_000 });
}

/** Call after any decision or punch fix, so the badge catches up straight away. */
export const refreshAttention = (qc: QueryClient) => qc.invalidateQueries({ queryKey: ATTENTION_KEY });

/** The count next to "Needs attention" in the top menu. Hidden when nothing is waiting. */
export function AttentionBadge() {
  const q = useAttention();
  const n = q.data?.count ?? 0;
  if (!n) return null;
  return (
    <span className="badge warn nav-badge" aria-label={`${n} waiting`}>
      {n > 99 ? '99+' : n}
    </span>
  );
}

const TYPE: Record<string, string> = { VACATION: 'Vacation', SICK: 'Sick', PERSONAL: 'Personal', BEREAVEMENT: 'Bereavement', OTHER: 'Time off' };

function days(start: string, end: string) {
  const s = DateTime.fromISO(start);
  const e = DateTime.fromISO(end);
  const n = e.diff(s, 'days').days + 1;
  return `${start === end ? s.toFormat('ccc LLL d') : `${s.toFormat('ccc LLL d')} – ${e.toFormat('ccc LLL d')}`} (${n} day${n === 1 ? '' : 's'})`;
}

const shiftText = (s: ShiftInfo | null | undefined) => (s ? `${s.name}, ${fmt(s.startUtc)}–${fmtTime(s.endUtc)}` : 'a shift that was removed');

function Dot({ color }: { color: string }) {
  return <span style={{ display: 'inline-block', width: 10, height: 10, borderRadius: 3, background: color }} aria-hidden />;
}

function Section({ title, count, children, empty }: { title: string; count: number; children: ReactNode; empty: string }) {
  return (
    <section style={{ marginBottom: 24 }}>
      <h2>
        {title} {count > 0 && <span className="badge warn">{count}</span>}
      </h2>
      {count === 0 ? <p className="muted">{empty}</p> : children}
    </section>
  );
}

/**
 * Needs attention: everything waiting for an admin on one page. Approve or deny requests
 * here, add a forgotten clock-out, or jump to the page that has the full details.
 */
export function AttentionPage() {
  const qc = useQueryClient();
  const q = useAttention();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [fixing, setFixing] = useState<{ session: FixableSession; suggested: string | null } | null>(null);

  const decide = async (kind: 'time-off' | 'shift-requests', id: string, decision: 'approve' | 'deny') => {
    setBusy(id);
    setError('');
    try {
      await api(`/${kind}/${id}/${decision}`, { method: 'POST', json: { note: notes[id] ?? '' } });
      await refreshAttention(qc);
      void qc.invalidateQueries({ queryKey: [kind] });
      void qc.invalidateQueries({ queryKey: ['audit'] });
      if (decision === 'approve') {
        // Approvals change who can work, or who works, which shift.
        for (const key of ['workers', 'shifts', 'coverage']) void qc.invalidateQueries({ queryKey: [key] });
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save the decision.');
      // Someone else may have decided it already: show the current list.
      void refreshAttention(qc);
    } finally {
      setBusy(null);
    }
  };

  const noteBox = (id: string, name: string) => (
    <label style={{ flex: 1, minWidth: 180 }}>
      <span className="sr-only">Note to {name} (optional)</span>
      <input
        placeholder="Note to the worker (optional)"
        value={notes[id] ?? ''}
        maxLength={500}
        onChange={(e) => setNotes((n) => ({ ...n, [id]: e.target.value }))}
        style={{ width: '100%' }}
      />
    </label>
  );

  const d = q.data;
  return (
    <>
      <div className="toolbar">
        <h1 style={{ margin: 0, marginRight: 'auto' }}>Needs attention</h1>
        {d && <span className="muted">Updated {fmtTime(d.checkedAt)}</span>}
        <button className="secondary" disabled={q.isFetching} onClick={() => void q.refetch()}>
          {q.isFetching ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>
      <p className="muted">Everything waiting for an admin. The number in the menu counts requests and forgotten clock-outs; it refreshes every minute.</p>
      {error && <p className="issue error" role="alert">{error}</p>}
      {q.isLoading && <p role="status">Loading…</p>}
      {q.isError && <p className="issue error" role="alert">{(q.error as Error).message}</p>}
      {d && d.count === 0 && <p className="issue ok" role="status">All caught up: no requests or forgotten clock-outs.</p>}

      {d && (
        <>
          <Section title="Time off requests" count={d.counts.timeOff} empty="No time off waiting.">
            {d.timeOff.map((t) => (
              <div key={t.id} className="card" style={{ marginBottom: 12 }}>
                <p style={{ margin: 0 }}>
                  <Dot color={t.worker.color} /> <strong>{t.worker.name}</strong> · {TYPE[t.type] ?? t.type} · {days(t.startDate, t.endDate)}
                </p>
                <p className="muted" style={{ margin: '4px 0' }}>
                  Asked {fmt(t.createdAt)}
                  {t.notes ? ` · “${t.notes}”` : ''}
                </p>
                <AiSummary kind="time-off" id={t.id} />
                {(t.warnings ?? []).map((w) => (
                  <p key={w.code + w.message} className="issue warning">{w.message}</p>
                ))}
                {t.conflicts > 0 && (
                  <p className="issue warning">
                    {t.worker.name} has {t.conflicts} shift{t.conflicts === 1 ? '' : 's'} during this time. Approving doesn’t remove them.
                  </p>
                )}
                <div className="toolbar" style={{ marginTop: 8 }}>
                  {noteBox(t.id, t.worker.name)}
                  <button disabled={busy === t.id} onClick={() => void decide('time-off', t.id, 'approve')}>Approve</button>
                  <button className="secondary" disabled={busy === t.id} onClick={() => void decide('time-off', t.id, 'deny')}>Deny</button>
                  <Link to="/time-off">Details</Link>
                </div>
              </div>
            ))}
          </Section>

          <Section title="Shift requests" count={d.counts.shiftRequests} empty="No pickups or swaps waiting.">
            {d.shiftRequests.map((r) => (
              <div key={r.id} className="card" style={{ marginBottom: 12 }}>
                <p style={{ margin: 0 }}>
                  <span className="badge">{r.type === 'PICKUP' ? 'Pickup' : 'Swap'}</span> <Dot color={r.requester.color} />{' '}
                  <strong>{r.requester.name}</strong>{' '}
                  {r.type === 'PICKUP'
                    ? `wants to pick up ${shiftText(r.shift)}`
                    : `wants to swap ${shiftText(r.giveShift)} for ${r.coworker?.name ?? 'a coworker'}’s ${shiftText(r.shift)}`}
                </p>
                <p className="muted" style={{ margin: '4px 0' }}>
                  Asked {fmt(r.createdAt)}
                  {r.type === 'SWAP' && r.coworker ? ` · ${r.coworker.name} agreed` : ''}
                  {r.note ? ` · “${r.note}”` : ''}
                </p>
                <AiSummary kind="shift-request" id={r.id} />
                <div className="toolbar" style={{ marginTop: 8 }}>
                  {noteBox(r.id, r.requester.name)}
                  <button disabled={busy === r.id} onClick={() => void decide('shift-requests', r.id, 'approve')}>Approve</button>
                  <button className="secondary" disabled={busy === r.id} onClick={() => void decide('shift-requests', r.id, 'deny')}>Deny</button>
                  <Link to="/shift-requests">Details</Link>
                </div>
              </div>
            ))}
          </Section>

          <Section title="Forgot to clock out?" count={d.counts.clockOuts} empty="Nobody looks like they forgot to clock out.">
            <div className="table-wrap">
              <table>
                <thead>
                  <tr><th>Worker</th><th>Clocked in</th><th>Shift</th><th><span className="sr-only">Actions</span></th></tr>
                </thead>
                <tbody>
                  {d.clockOuts.map((s) => (
                    <tr key={s.id}>
                      <td><Dot color={s.worker.color} /> {s.worker.name}</td>
                      <td>{fmt(s.clockInAt)}</td>
                      <td>{s.shift ? `${s.shift.name}, ended ${fmt(s.shift.endUtc)}` : <span className="muted">No shift</span>}</td>
                      <td className="toolbar" style={{ margin: 0 }}>
                        <button
                          onClick={() =>
                            setFixing({ session: { id: s.id, worker: s.worker, clockInAt: s.clockInAt, clockOutAt: null, breaks: s.breaks }, suggested: s.shift?.endUtc ?? null })
                          }
                        >
                          Add clock-out
                        </button>
                        <Link to={`/punches?week=${fmt(s.clockInAt, 'yyyy-MM-dd')}`}>Time punches</Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Section>

          <Section title="Open shifts in the next 7 days" count={d.counts.openShifts} empty="Every shift in the next 7 days is filled.">
            <div className="table-wrap">
              <table>
                <thead>
                  <tr><th>Shift</th><th>Filled</th><th>Pickup requests</th><th><span className="sr-only">Actions</span></th></tr>
                </thead>
                <tbody>
                  {d.openShifts.map((s) => (
                    <tr key={s.id}>
                      <td>{shiftText(s)}</td>
                      <td>{s.filled} of {s.headcount}</td>
                      <td>{s.pickupRequests > 0 ? <span className="badge warn">{s.pickupRequests} waiting</span> : <span className="muted">None</span>}</td>
                      <td><Link to={`/?week=${s.localDate}`}>Open in schedule</Link></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Section>
        </>
      )}

      {fixing && <PunchFixDialog session={fixing.session} suggestedClockOut={fixing.suggested} onClose={() => setFixing(null)} />}
    </>
  );
}
