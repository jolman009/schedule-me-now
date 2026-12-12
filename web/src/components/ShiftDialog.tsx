import { useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { EARLY_START_LABEL, PREMIUM_MULTIPLIER, formatMoney, minutesBetween } from '@shift/core';
import type { AssignmentPay } from '@shift/core';
import { api } from '../api';
import type { Issue } from '@shift/core';
import type { Assignment, RankedCandidate, Shift } from '../types';
import { fmtRange, fromInputValue, getTz, hours, toInputValue } from '../time';
import { Modal, errorText, useGapGuard, useUi } from './ui';

interface Props {
  shift: Shift;
  /** Other shifts in view (for swaps). */
  allShifts: Shift[];
  onClose: () => void;
  /** Open the "add a shift" form at this shift's day and hours (a concurrent shift). */
  onAddSameTime?: (s: Shift) => void;
}

function IssueList({ issues }: { issues: Issue[] }) {
  if (!issues.length) return null;
  return (
    <div>
      {issues.map((i, n) => (
        <div key={n} className={`issue ${i.severity}`}>
          {i.severity === 'error' ? '⛔' : '⚠️'} {i.message}
        </div>
      ))}
    </div>
  );
}

export function ShiftDialog({ shift, allShifts, onClose, onAddSameTime }: Props) {
  const qc = useQueryClient();
  const { toast } = useUi();
  const guard = useGapGuard();
  const [busy, setBusy] = useState(false);
  const [workerId, setWorkerId] = useState('');
  const [showAll, setShowAll] = useState(false);
  const [replacements, setReplacements] = useState<RankedCandidate[] | null>(null);

  const candidates = useQuery({
    queryKey: ['candidates', shift.id, shift.assignments.map((a) => a.id + a.status).join()],
    queryFn: () => api<RankedCandidate[]>(`/shifts/${shift.id}/candidates`),
  });

  // Once the shift is deleted, don't refetch its candidate list (it would 404).
  const removed = useRef(false);
  const refresh = () =>
    qc.invalidateQueries({ predicate: (q) => !(removed.current && q.queryKey[0] === 'candidates' && q.queryKey[1] === shift.id) });
  const run = async (fn: () => Promise<unknown>, success: string) => {
    setBusy(true);
    try {
      const r = (await fn()) as { warnings?: Issue[] } | null;
      if (r === null) return; // cancelled at gap prompt
      toast('success', success);
      r?.warnings?.forEach((w) => toast('warning', w.message));
      await refresh();
    } catch (e) {
      toast('error', errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const assign = (id: string) =>
    run(() => api(`/shifts/${shift.id}/assignments`, { method: 'POST', json: { workerId: id } }), 'Worker assigned');

  const close = () => {
    removed.current = true;
    onClose();
  };
  const deleteShift = () => {
    const who = shift.assignments.filter((a) => a.status === 'ASSIGNED').map((a) => a.worker.name);
    const msg =
      `Delete "${shift.name}" (${fmtRange(new Date(shift.startUtc), new Date(shift.endUtc))})?` +
      (who.length ? `\n\n${who.join(', ')} will be taken off it.` : '') +
      '\n\nThis can’t be undone.';
    if (!window.confirm(msg)) return;
    void run(async () => {
      const r = await guard((force) => api(`/shifts/${shift.id}${force ? '?force=true' : ''}`, { method: 'DELETE' }));
      if (r !== null) close();
      return r === null ? null : {};
    }, 'Shift deleted');
  };

  const active = shift.assignments.filter((a) => a.status === 'ASSIGNED');
  const calledOut = shift.assignments.filter((a) => a.status === 'CALLED_OUT');
  const officialMins = minutesBetween(new Date(shift.startUtc), new Date(shift.endUtc));
  const list = (candidates.data ?? []).filter((c) => showAll || c.eligible);

  return (
    <Modal title={`${shift.name} — ${shift.localDate}`} onClose={onClose}>
      <p>
        <strong>{fmtRange(new Date(shift.startUtc), new Date(shift.endUtc))}</strong> ({getTz().replace(/_/g, ' ')}) ·{' '}
        {hours(officialMins)} real time
        {shift.template && officialMins !== shift.template.durationMinutes && (
          <span className="badge warn" style={{ marginLeft: 6 }}>DST: {hours(shift.template.durationMinutes)} nominal</span>
        )}
      </p>
      <div className="row">
        {onAddSameTime && (
          <button className="small secondary" disabled={busy} onClick={() => onAddSameTime(shift)}>
            Add another shift at this time
          </button>
        )}
        <button className="small danger" disabled={busy} onClick={deleteShift}>
          Delete shift
        </button>
      </div>
      {shift.notes && <p className="muted">{shift.notes}</p>}
      {active.length === 0 && (
        <div className="gap-alert" role="alert">
          <span className="gap-word">OPEN</span> Nobody is assigned — this shift is a coverage gap.
        </div>
      )}

      <h3>On this shift{shift.payCents != null && <span className="muted" style={{ fontWeight: 'normal' }}> · {formatMoney(shift.payCents)} total</span>}</h3>
      {active.length === 0 && <p className="muted">No one yet.</p>}
      {active.map((a) => (
        <AssignmentEditor key={a.id} a={a} shift={shift} allShifts={allShifts} busy={busy} run={run} guard={guard} onReplacements={setReplacements} />
      ))}
      {calledOut.map((a) => (
        <p key={a.id} className="issue warning">
          {a.worker.name} called out{a.calloutReason ? `: ${a.calloutReason}` : ''}
        </p>
      ))}

      {replacements && (
        <div className="card" style={{ marginTop: 12 }}>
          <h3 style={{ marginTop: 0 }}>Suggested replacements</h3>
          <p className="muted">Ranked by availability, hours already worked this week, and rest between shifts.</p>
          <ol>
            {replacements.filter((r) => r.eligible).slice(0, 6).map((r) => (
              <li key={r.workerId} style={{ marginBottom: 8 }}>
                <div className="row spread">
                  <span>
                    <strong>{r.workerName}</strong> — score {r.score}
                    <br />
                    <span className="muted">{r.reasons.join(' · ')}</span>
                  </span>
                  <button className="small" disabled={busy} onClick={() => assign(r.workerId).then(() => setReplacements(null))}>
                    Assign {r.workerName.split(' ')[0]}
                  </button>
                </div>
                <IssueList issues={r.issues} />
              </li>
            ))}
          </ol>
          {!replacements.some((r) => r.eligible) && <p className="issue error">No eligible replacements — consider overtime or an agency worker.</p>}
        </div>
      )}

      <h3>Assign a worker</h3>
      <div className="field">
        <label htmlFor="assign-worker">Available workers (best match first)</label>
        <div className="row">
          <select id="assign-worker" value={workerId} onChange={(e) => setWorkerId(e.target.value)} style={{ flex: 1, minWidth: 200 }}>
            <option value="">{candidates.isLoading ? 'Loading…' : 'Choose a worker'}</option>
            {list.map((c) => (
              <option key={c.workerId} value={c.workerId} disabled={!c.eligible}>
                {c.eligible ? '' : '⛔ '}
                {c.workerName} — {c.weeklyHours}h this week
                {c.issues.length ? ` — ${c.issues.map((i) => (i.severity === 'error' ? '⛔ ' : '⚠ ') + i.code.replace(/_/g, ' ').toLowerCase()).join(', ')}` : ''}
              </option>
            ))}
          </select>
          <button disabled={!workerId || busy} onClick={() => assign(workerId).then(() => setWorkerId(''))}>
            Assign
          </button>
        </div>
        <label style={{ fontWeight: 400, marginTop: 6 }}>
          <input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} style={{ minHeight: 0, marginRight: 6 }} />
          Also show unavailable workers (with reasons)
        </label>
        {workerId && <IssueList issues={candidates.data?.find((c) => c.workerId === workerId)?.issues ?? []} />}
      </div>

      <ShiftTimesEditor shift={shift} busy={busy} run={run} guard={guard} />
    </Modal>
  );
}

type Run = (fn: () => Promise<unknown>, success: string) => Promise<void>;
type Guard = ReturnType<typeof useGapGuard>;

function AssignmentEditor({ a, shift, allShifts, busy, run, guard, onReplacements }: {
  a: Assignment; shift: Shift; allShifts: Shift[]; busy: boolean; run: Run; guard: Guard; onReplacements: (r: RankedCandidate[]) => void;
}) {
  const [start, setStart] = useState(toInputValue(a.actualStartUtc));
  const [end, setEnd] = useState(toInputValue(a.actualEndUtc));
  const [swapWith, setSwapWith] = useState('');
  const early = a.actualStartUtc ? minutesBetween(new Date(a.actualStartUtc), new Date(shift.startUtc)) : 0;
  const swapOptions = allShifts
    .filter((s) => s.id !== shift.id)
    .flatMap((s) => s.assignments.filter((x) => x.status === 'ASSIGNED' && x.workerId !== a.workerId).map((x) => ({ s, x })));

  return (
    <div className="card" style={{ borderLeft: `8px solid ${a.worker.color}`, marginBottom: 10 }}>
      <div className="row spread">
        <strong>{a.worker.name}</strong>
        {early > 0 && <span className="badge early">⏰ {hours(early)} {EARLY_START_LABEL}</span>}
      </div>
      <PayLine pay={a.pay} />
      {early > 0 && (
        <p className="muted" style={{ margin: '4px 0' }}>
          Starts {fmtRange(new Date(a.actualStartUtc!), new Date(shift.startUtc))} — planned handoff overlap with the previous worker, not a conflict.
          {a.earlyStartReason && ` Reason: ${a.earlyStartReason}`}
        </p>
      )}
      <div className="grid-2">
        <div className="field">
          <label htmlFor={`as-${a.id}`}>Actual start (blank = official)</label>
          <input id={`as-${a.id}`} type="datetime-local" value={start} onChange={(e) => setStart(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor={`ae-${a.id}`}>Actual end (blank = official)</label>
          <input id={`ae-${a.id}`} type="datetime-local" value={end} onChange={(e) => setEnd(e.target.value)} />
        </div>
      </div>
      <div className="row">
        <button
          className="small"
          disabled={busy}
          onClick={() =>
            run(
              () =>
                guard((force) =>
                  api(`/assignments/${a.id}${force ? '?force=true' : ''}`, {
                    method: 'PATCH',
                    json: { actualStartUtc: fromInputValue(start), actualEndUtc: fromInputValue(end) },
                  }),
                ),
              'Actual times saved',
            )
          }
        >
          Save times
        </button>
        <button
          className="small secondary"
          disabled={busy}
          onClick={() => {
            const reason = window.prompt(`Call-out reason for ${a.worker.name}?`, 'Sick');
            if (reason === null) return;
            run(async () => {
              const r = await api<{ replacements: RankedCandidate[] }>(`/assignments/${a.id}/callout`, { method: 'POST', json: { reason } });
              onReplacements(r.replacements);
              return r;
            }, `${a.worker.name} called out — shift is open`);
          }}
        >
          Call out
        </button>
        <button
          className="small danger"
          disabled={busy}
          onClick={() =>
            run(() => guard((force) => api(`/assignments/${a.id}${force ? '?force=true' : ''}`, { method: 'DELETE' })), 'Worker removed')
          }
        >
          Unassign
        </button>
      </div>
      {swapOptions.length > 0 && (
        <div className="row" style={{ marginTop: 8 }}>
          <label htmlFor={`sw-${a.id}`} className="sr-only">Swap with</label>
          <select id={`sw-${a.id}`} value={swapWith} onChange={(e) => setSwapWith(e.target.value)} style={{ flex: 1, minWidth: 180 }}>
            <option value="">Swap with…</option>
            {swapOptions.map(({ s, x }) => (
              <option key={x.id} value={x.id}>
                {x.worker.name} — {s.name} {s.localDate}
              </option>
            ))}
          </select>
          <button
            className="small secondary"
            disabled={!swapWith || busy}
            onClick={() => run(() => api('/assignments/swap', { method: 'POST', json: { a: a.id, b: swapWith } }), 'Shifts swapped')}
          >
            Swap
          </button>
        </div>
      )}
    </div>
  );
}

function ShiftTimesEditor({ shift, busy, run, guard }: { shift: Shift; busy: boolean; run: Run; guard: Guard }) {
  const [start, setStart] = useState(toInputValue(shift.startUtc));
  const [end, setEnd] = useState(toInputValue(shift.endUtc));
  return (
    <details style={{ marginTop: 12 }}>
      <summary><strong>Change this shift’s times</strong></summary>
      <p className="muted">Changes apply to this week only. Edit templates to change future weeks.</p>
      <div className="grid-2">
        <div className="field">
          <label htmlFor="ss">Official start</label>
          <input id="ss" type="datetime-local" value={start} onChange={(e) => setStart(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="se">Official end</label>
          <input id="se" type="datetime-local" value={end} onChange={(e) => setEnd(e.target.value)} />
        </div>
      </div>
      <div className="row">
        <button
          className="small"
          disabled={busy}
          onClick={() =>
            run(
              () =>
                guard((force) =>
                  api(`/shifts/${shift.id}${force ? '?force=true' : ''}`, {
                    method: 'PATCH',
                    json: { startUtc: fromInputValue(start), endUtc: fromInputValue(end) },
                  }),
                ),
              'Shift times updated',
            )
          }
        >
          Save shift times
        </button>
      </div>
    </details>
  );
}

/** "8h × $21.50 = $172.00", with the time-and-a-half part spelled out. Admins only. */
function PayLine({ pay }: { pay?: AssignmentPay | null }) {
  if (!pay) return null;
  const h = (n: number) => `${Math.round(n * 100) / 100}h`;
  if (pay.rateCents == null) {
    return <p className="muted" style={{ margin: '4px 0' }}>{h(pay.hours)} paid · no hourly wage set (add one on the Workers page)</p>;
  }
  const why = [pay.overtimeHours > 0 && `${h(pay.overtimeHours)} overtime`, pay.holidayHours > 0 && `${h(pay.holidayHours)} holiday`].filter(Boolean).join(', ');
  return (
    <p style={{ margin: '4px 0' }}>
      <strong>{formatMoney(pay.cents!)}</strong>{' '}
      <span className="muted">
        {' · '}
        {[
          (pay.regularHours > 0 || pay.premiumHours === 0) && `${h(pay.regularHours)} × ${formatMoney(pay.rateCents)}`,
          pay.premiumHours > 0 && `${h(pay.premiumHours)} × ${formatMoney(Math.round(pay.rateCents * PREMIUM_MULTIPLIER))} (${why})`,
        ]
          .filter(Boolean)
          .join(' + ')}
      </span>
    </p>
  );
}
