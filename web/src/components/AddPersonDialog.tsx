import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { defaultAddTarget, jobNames, type Issue, type ShiftBlock } from '@shift/core';
import { api } from '../api';
import type { Position, RankedCandidate, Shift } from '../types';
import { fmtRange } from '../time';
import { Modal, errorText, useUi } from './ui';

/** The choice that makes a new shift at the same hours instead of joining one. */
const NEW_JOB = 'new';

/**
 * Add a person to a block of time in one step: pick what they'll do (one of the shifts
 * already there, or a different job), then tap a worker. A different job becomes its own
 * shift at the same hours, saved together with its person. Slides up from the bottom on phones.
 */
export function AddPersonDialog({ block, onClose }: { block: ShiftBlock<Shift>; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useUi();
  const form = useRef<HTMLFormElement>(null);
  const [chosen, setTarget] = useState(() => defaultAddTarget(block));
  const [positionId, setPositionId] = useState('');
  const [name, setName] = useState('');
  const [showAll, setShowAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const problem = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (failed) problem.current?.scrollIntoView({ block: 'nearest' });
  }, [failed]);

  // The chosen shift can disappear while the form is open (another admin removed it).
  const target = chosen === NEW_JOB || block.shifts.some((s) => s.id === chosen) ? chosen : defaultAddTarget(block);
  const newJob = target === NEW_JOB;
  const jobs = jobNames(block.shifts);
  // Every shift in the block has the same hours, so any of them can say who is free then.
  const shift = block.shifts.find((s) => s.id === target) ?? block.shifts[0];
  const working = (s: Shift) => s.assignments.filter((a) => a.status === 'ASSIGNED');
  const onBlock = new Set(block.shifts.flatMap(working).map((a) => a.workerId));
  const full = !newJob && working(shift).length >= shift.headcount;

  const candidates = useQuery({
    queryKey: ['candidates', shift.id, shift.assignments.map((a) => a.id + a.status).join()],
    queryFn: () => api<RankedCandidate[]>(`/shifts/${shift.id}/candidates`),
  });
  const templates = useQuery({ queryKey: ['templates'], queryFn: () => api<{ positions: Position[] }>('/templates') });
  const positions = (templates.data?.positions ?? []).filter((p) => p.active);
  // Someone who called out of these hours isn't offered for them again; shift details still can.
  const calledOut = new Set(block.shifts.flatMap((s) => s.assignments).filter((a) => a.status === 'CALLED_OUT').map((a) => a.workerId));
  const others = (candidates.data ?? [])
    .filter((c) => !onBlock.has(c.workerId))
    .map((c) => (calledOut.has(c.workerId) ? { ...c, eligible: false } : c));
  const available = others.filter((c) => c.eligible);
  const unavailable = others.filter((c) => !c.eligible);

  const save = async (worker?: RankedCandidate) => {
    if (newJob && !form.current!.reportValidity()) return;
    setBusy(true);
    setFailed(null);
    try {
      const r = newJob
        ? await api<{ warnings: Issue[] }>('/shifts', {
            method: 'POST',
            json: {
              name: name.trim(),
              startUtc: new Date(block.start).toISOString(),
              endUtc: new Date(block.end).toISOString(),
              positionId: positionId || null,
              breakMinutes: block.shifts[0].breakMinutes,
              workerId: worker?.workerId,
            },
          })
        : await api<{ warnings: Issue[] }>(`/shifts/${shift.id}/assignments`, { method: 'POST', json: { workerId: worker!.workerId } });
      toast('success', worker ? `${worker.workerName} added` : `${name.trim()} added, open`);
      // Skip the "already has enough" warning only if the form just said so.
      r.warnings.filter((w) => !(full && w.code === 'OVERSTAFFED')).forEach((w) => toast('warning', w.message));
      onClose();
      void qc.invalidateQueries();
    } catch (e) {
      // Shown in the form: messages behind an open form can't be seen.
      setFailed(errorText(e));
      setBusy(false);
      void qc.invalidateQueries();
    }
  };

  const choosePosition = (id: string) => {
    // Fill in the name from the position, unless something else was typed.
    const previous = positions.find((p) => p.id === positionId)?.name ?? '';
    if (!name.trim() || name === previous) setName(positions.find((p) => p.id === id)?.name ?? '');
    setPositionId(id);
  };

  return (
    <Modal title="Add a person" className="sheet" onClose={onClose}>
      <p className="muted" style={{ marginTop: 0 }}>{fmtRange(block.start, block.end)}</p>
      <form ref={form} onSubmit={(e) => e.preventDefault()}>
        <fieldset className="job-choice" disabled={busy}>
          <legend>What will they do?</legend>
          {block.shifts.map((s) => (
            <label key={s.id}>
              <input type="radio" name="job" checked={target === s.id} onChange={() => setTarget(s.id)} />
              <span>
                {jobs.get(s.id)}{' '}
                <span className="muted">{working(s).length} of {s.headcount} on</span>
              </span>
            </label>
          ))}
          <label>
            <input type="radio" name="job" checked={newJob} onChange={() => setTarget(NEW_JOB)} />
            <span>A different job</span>
          </label>
        </fieldset>
        {newJob && (
          <div className="grid-2">
            {positions.length > 0 && (
              <div className="field">
                <label htmlFor="ap-position">Position</label>
                <select id="ap-position" value={positionId} onChange={(e) => choosePosition(e.target.value)} disabled={busy}>
                  <option value="">(none)</option>
                  {positions.map((p) => (
                    <option key={p.id} value={p.id}>{p.name}</option>
                  ))}
                </select>
              </div>
            )}
            <div className="field">
              <label htmlFor="ap-name">Shift name</label>
              <input id="ap-name" value={name} onChange={(e) => setName(e.target.value)} required pattern=".*\S.*" maxLength={60} placeholder="Stocker" disabled={busy} />
            </div>
          </div>
        )}
      </form>
      {full && <p className="muted">This shift is set for {shift.headcount}. You can still add someone.</p>}

      <h3>Who?</h3>
      {failed && <p ref={problem} className="issue error" role="alert">{failed}</p>}
      {candidates.isLoading && <p>Loading workers…</p>}
      {candidates.error && <p className="issue error">{errorText(candidates.error)}</p>}
      {candidates.data && !available.length && <p className="muted">No one is available for these hours.</p>}
      <div className="pick-list">
        {available.map((c) => (
          <PickButton key={c.workerId} c={c} disabled={busy} onPick={() => save(c)} />
        ))}
        {showAll && unavailable.map((c) => <PickButton key={c.workerId} c={c} calledOut={calledOut.has(c.workerId)} disabled />)}
        {newJob && (
          <button type="button" className="secondary pick" disabled={busy} onClick={() => save()}>
            Leave it open for now
          </button>
        )}
      </div>
      {unavailable.length > 0 && (
        <label style={{ fontWeight: 400, marginTop: 10 }}>
          <input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} style={{ minHeight: 0, marginRight: 6 }} />
          Also show unavailable workers (with reasons)
        </label>
      )}
    </Modal>
  );
}

function PickButton({ c, calledOut, disabled, onPick }: { c: RankedCandidate; calledOut?: boolean; disabled: boolean; onPick?: () => void }) {
  return (
    <button type="button" className="secondary pick" disabled={disabled} onClick={onPick}>
      <span className="pick-name">
        {c.workerName} <span className="muted">{c.weeklyHours}h this week</span>
      </span>
      {calledOut && <span className="pick-issue">⛔ Called out of these hours</span>}
      {c.issues.map((i, n) => (
        <span key={n} className="pick-issue">{i.severity === 'error' ? '⛔' : '⚠️'} {i.message}</span>
      ))}
    </button>
  );
}
