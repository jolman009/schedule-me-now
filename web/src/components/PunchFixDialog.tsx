import { FormEvent, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import { fromInputValue, toInputValue } from '../time';
import { errorText, Modal, useUi } from './ui';

/** The parts of a clock-in session the dialog edits (as GET /api/punches returns them). */
export interface FixableSession {
  id: string;
  worker: { id: string; name: string };
  clockInAt: string;
  clockOutAt: string | null;
  breaks: { startAt: string; endAt: string | null }[];
}

interface Props {
  /** The session to fix, or null to add a missing clock-in. */
  session: FixableSession | null;
  /** Workers to pick from when adding. */
  workers?: { id: string; name: string }[];
  /** Pre-fill the clock-out (e.g. the shift's end, for a forgotten clock-out). */
  suggestedClockOut?: string | null;
  onClose: () => void;
}

interface BreakRow { key: number; start: string; end: string; /** The saved times, kept exactly if the admin doesn't change them. */ was?: { startAt: string; endAt: string | null } }

/** The input's time, or the original to the second if the admin left it as it was (inputs only show minutes). */
const keep = (value: string, original: string | null | undefined) => (original && value === toInputValue(original) ? original : fromInputValue(value));

/**
 * Fix a worker's clock-in: change the clock-in or clock-out time, add a forgotten clock-out,
 * fix breaks, or remove a clock-in made by mistake. Every change needs a reason; the worker
 * gets an alert with it, and the Activity log keeps the before and after.
 */
export function PunchFixDialog({ session, workers = [], suggestedClockOut, onClose }: Props) {
  const qc = useQueryClient();
  const { toast } = useUi();
  const adding = session === null;
  const [workerId, setWorkerId] = useState(session?.worker.id ?? '');
  const [clockIn, setClockIn] = useState(toInputValue(session?.clockInAt));
  const [stillIn, setStillIn] = useState(!adding && !session.clockOutAt && !suggestedClockOut);
  const [clockOut, setClockOut] = useState(toInputValue(session?.clockOutAt ?? suggestedClockOut ?? null));
  const [breaks, setBreaks] = useState<BreakRow[]>(
    (session?.breaks ?? []).map((b, i) => ({ key: i, start: toInputValue(b.startAt), end: toInputValue(b.endAt), was: b })),
  );
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const setBreak = (key: number, change: Partial<BreakRow>) => setBreaks((list) => list.map((b) => (b.key === key ? { ...b, ...change } : b)));

  const done = async (message: string) => {
    await qc.invalidateQueries({ queryKey: ['punches'] });
    void qc.invalidateQueries({ queryKey: ['audit'] });
    void qc.invalidateQueries({ queryKey: ['attention'] });
    toast('success', message);
    onClose();
  };

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    const body = {
      clockInAt: keep(clockIn, session?.clockInAt),
      clockOutAt: stillIn ? null : keep(clockOut, session?.clockOutAt),
      breaks: breaks.map((b) => ({ startAt: keep(b.start, b.was?.startAt), endAt: keep(b.end, b.was?.endAt) })),
      reason,
    };
    if (!body.clockInAt) return setError('Enter the clock-in time.');
    if (!stillIn && !body.clockOutAt) return setError('Enter the clock-out time, or tick “Still clocked in”.');
    if (body.breaks.some((b) => !b.startAt)) return setError('Each break needs a start time.');
    if (adding && !workerId) return setError('Pick the worker.');
    setBusy(true);
    try {
      if (adding) await api('/punches/sessions', { method: 'POST', json: { ...body, workerId } });
      else await api(`/punches/sessions/${session.id}`, { method: 'PUT', json: body });
      await done(adding ? 'Clock-in added. The worker was told.' : 'Clock-in fixed. The worker was told.');
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!session) return;
    if (reason.trim().length < 3) return setError('Say why you’re removing it (at least 3 characters).');
    if (!window.confirm(`Remove ${session.worker.name}’s clock-in? Their hours for it will be gone.`)) return;
    setBusy(true);
    setError('');
    try {
      await api(`/punches/sessions/${session.id}`, { method: 'DELETE', json: { reason } });
      await done('Clock-in removed. The worker was told.');
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={adding ? 'Add a clock-in' : `Fix ${session.worker.name}’s clock-in`} onClose={onClose}>
      <form onSubmit={save}>
        {adding && (
          <div className="field">
            <label htmlFor="pf-worker">Worker</label>
            <select id="pf-worker" value={workerId} onChange={(e) => setWorkerId(e.target.value)} required>
              <option value="">Pick a worker…</option>
              {workers.map((w) => (
                <option key={w.id} value={w.id}>{w.name}</option>
              ))}
            </select>
          </div>
        )}
        <div className="field">
          <label htmlFor="pf-in">Clocked in</label>
          <input id="pf-in" type="datetime-local" value={clockIn} onChange={(e) => setClockIn(e.target.value)} required />
        </div>
        <div className="field">
          <label htmlFor="pf-out">Clocked out</label>
          <input id="pf-out" type="datetime-local" value={stillIn ? '' : clockOut} disabled={stillIn} onChange={(e) => setClockOut(e.target.value)} />
          <label style={{ fontWeight: 400, marginTop: 6, display: 'flex', alignItems: 'center', gap: 6 }}>
            <input type="checkbox" checked={stillIn} onChange={(e) => setStillIn(e.target.checked)} /> Still clocked in (no clock-out yet)
          </label>
        </div>

        <fieldset className="field" style={{ border: '1px solid var(--border)', borderRadius: 8, padding: '8px 12px' }}>
          <legend>Breaks</legend>
          {breaks.length === 0 && <p className="muted" style={{ margin: '4px 0' }}>No breaks.</p>}
          {breaks.map((b, i) => (
            <div key={b.key} style={{ display: 'flex', gap: 8, alignItems: 'end', flexWrap: 'wrap', marginBottom: 8 }}>
              <div>
                <label htmlFor={`pf-bs-${b.key}`}>Break {i + 1} start</label>
                <input id={`pf-bs-${b.key}`} type="datetime-local" value={b.start} onChange={(e) => setBreak(b.key, { start: e.target.value })} />
              </div>
              <div>
                <label htmlFor={`pf-be-${b.key}`}>End</label>
                <input id={`pf-be-${b.key}`} type="datetime-local" value={b.end} onChange={(e) => setBreak(b.key, { end: e.target.value })} />
              </div>
              <button type="button" className="secondary small" onClick={() => setBreaks((list) => list.filter((x) => x.key !== b.key))} aria-label={`Remove break ${i + 1}`}>
                Remove
              </button>
            </div>
          ))}
          <button
            type="button"
            className="secondary small"
            onClick={() => setBreaks((list) => [...list, { key: Math.max(-1, ...list.map((x) => x.key)) + 1, start: '', end: '' }])}
          >
            + Add break
          </button>
        </fieldset>

        <div className="field">
          <label htmlFor="pf-reason">Reason (the worker sees this)</label>
          <textarea id="pf-reason" rows={2} style={{ width: '100%', boxSizing: 'border-box' }} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Forgot to clock out; closed at 10 PM" required minLength={3} maxLength={500} />
        </div>

        {error && <p className="issue error" role="alert">{error}</p>}

        <div style={{ display: 'flex', gap: 8, justifyContent: 'space-between', flexWrap: 'wrap' }}>
          {!adding ? (
            <button type="button" className="danger" disabled={busy} onClick={() => void remove()}>
              Remove clock-in
            </button>
          ) : (
            <span />
          )}
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="secondary" onClick={onClose} disabled={busy}>Cancel</button>
            <button type="submit" disabled={busy}>{busy ? 'Saving…' : adding ? 'Add clock-in' : 'Save fix'}</button>
          </div>
        </div>
      </form>
    </Modal>
  );
}
