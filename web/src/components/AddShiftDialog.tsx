import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import type { Position, Shift } from '../types';
import type { Issue } from '@shift/core';
import { addDays, fmtRange, localWallToUtc } from '../time';
import { Modal, errorText, useUi } from './ui';

const toMinutes = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
};

const toClock = (minutes: number) => `${String(Math.floor((minutes % 1440) / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

/**
 * Add a one-off shift on any day, past or future, e.g. to record who actually
 * worked on a day that had nothing scheduled. The new shift opens right away
 * so workers can be added to it.
 *
 * With `give`, the shift is for that worker: join one of the day's shifts, or make a new one.
 */
export function AddShiftDialog({
  defaultDate,
  defaultStart = 9 * 60,
  give,
  onClose,
  onCreated,
}: {
  defaultDate: string;
  /** Minutes from midnight. */
  defaultStart?: number;
  give?: { worker: { id: string; name: string }; /** Shifts that day they could join. */ shifts: Shift[] };
  onClose: () => void;
  onCreated?: (s: Shift) => void;
}) {
  const qc = useQueryClient();
  const { toast } = useUi();
  const [name, setName] = useState('Extra shift');
  const [date, setDate] = useState(defaultDate);
  const [start, setStart] = useState(toClock(defaultStart));
  const [end, setEnd] = useState(toClock(defaultStart + 8 * 60));
  const [positionId, setPositionId] = useState('');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  // Positions come with the templates; a business with none just doesn't see the field.
  const templates = useQuery({ queryKey: ['templates'], queryFn: () => api<{ positions: Position[] }>('/templates') });
  const positions = (templates.data?.positions ?? []).filter((p) => p.active);

  const overnight = !!start && !!end && toMinutes(end) <= toMinutes(start);

  /** Save, then close. Problems show in the form: messages behind an open form can't be seen. */
  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setFailed(null);
    try {
      await work();
    } catch (err) {
      setFailed(errorText(err));
      setBusy(false);
    }
  };
  const given = async (warnings: Issue[]) => {
    toast('success', `${give!.worker.name} added`);
    warnings.forEach((w) => toast('warning', w.message));
    onClose();
    void qc.invalidateQueries();
  };
  const join = (s: Shift) =>
    run(async () => {
      const r = await api<{ warnings: Issue[] }>(`/shifts/${s.id}/assignments`, { method: 'POST', json: { workerId: give!.worker.id } });
      await given(r.warnings);
    });

  const save = (e: React.FormEvent) => {
    e.preventDefault();
    return run(async () => {
      const startUtc = localWallToUtc(date, toMinutes(start));
      // An end time at or before the start runs past midnight into the next day.
      const endUtc = localWallToUtc(overnight ? addDays(date, 1) : date, toMinutes(end));
      const shift = await api<Shift & { warnings: Issue[] }>('/shifts', {
        method: 'POST',
        json: {
          name: name.trim(),
          startUtc: startUtc.toISOString(),
          endUtc: endUtc.toISOString(),
          positionId: positionId || null,
          workerId: give?.worker.id,
        },
      });
      if (give) return given(shift.warnings);
      toast('success', 'Shift added');
      await qc.invalidateQueries();
      onCreated?.(shift);
    });
  };

  return (
    <Modal title={give ? `Give ${give.worker.name} a shift` : 'Add a shift'} className={give ? 'sheet' : undefined} onClose={onClose}>
      {failed && <p ref={(e) => e?.scrollIntoView({ block: 'nearest' })} className="issue error" role="alert">{failed}</p>}
      {give && give.shifts.length > 0 && (
        <>
          <h3 style={{ marginTop: 0 }}>Join a shift that day</h3>
          <div className="pick-list">
            {give.shifts.map((s) => {
              const left = s.headcount - s.assignments.filter((a) => a.status === 'ASSIGNED').length;
              return (
                <button key={s.id} type="button" className="secondary pick" disabled={busy} onClick={() => join(s)}>
                  <span className="pick-name">
                    {s.name} <span className="muted">{left > 0 ? `${left} to fill` : 'full, can still add'}</span>
                  </span>
                  <span className="pick-issue">{fmtRange(new Date(s.startUtc), new Date(s.endUtc))}</span>
                </button>
              );
            })}
          </div>
          <h3>Or make a new one</h3>
        </>
      )}
      <form onSubmit={save} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <label>
          Name
          <input value={name} onChange={(e) => setName(e.target.value)} required maxLength={60} />
        </label>
        <label>
          Day
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} required />
        </label>
        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
          <label>
            Starts
            <input type="time" value={start} onChange={(e) => setStart(e.target.value)} required />
          </label>
          <label>
            Ends
            <input type="time" value={end} onChange={(e) => setEnd(e.target.value)} required />
          </label>
        </div>
        {positions.length > 0 && (
          <label>
            Position
            <select value={positionId} onChange={(e) => setPositionId(e.target.value)}>
              <option value="">(none)</option>
              {positions.map((p) => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </select>
          </label>
        )}
        {overnight && <p className="muted">Ends the next day (runs past midnight).</p>}
        {!give && <p className="muted">Past days are fine: use this to record who worked a day that had no shift.</p>}
        <div style={{ display: 'flex', gap: 8 }}>
          <button type="submit" disabled={busy || !name.trim()}>Add shift</button>
          <button type="button" className="secondary" onClick={onClose}>Cancel</button>
        </div>
      </form>
    </Modal>
  );
}
