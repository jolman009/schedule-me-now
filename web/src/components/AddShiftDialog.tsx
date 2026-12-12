import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import type { Position, Shift } from '../types';
import { addDays, inTz, localWallToUtc } from '../time';
import { Modal, errorText, useUi } from './ui';

const toMinutes = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
};

/**
 * Add a one-off shift on any day, past or future, e.g. to record who actually
 * worked on a day that had nothing scheduled. The new shift opens right away
 * so workers can be added to it.
 *
 * With `sameTimeAs`, the form starts on that shift's day and hours, to add a
 * concurrent shift in the same block (e.g. a stocker next to a cashier). The
 * existing shift is not changed.
 */
export function AddShiftDialog({
  defaultDate,
  sameTimeAs,
  onClose,
  onCreated,
}: {
  defaultDate: string;
  sameTimeAs?: Shift;
  onClose: () => void;
  onCreated: (s: Shift) => void;
}) {
  const qc = useQueryClient();
  const { toast } = useUi();
  const [name, setName] = useState(sameTimeAs ? sameTimeAs.name : 'Extra shift');
  const [date, setDate] = useState(sameTimeAs?.localDate ?? defaultDate);
  const [start, setStart] = useState(sameTimeAs ? inTz(sameTimeAs.startUtc).toFormat('HH:mm') : '09:00');
  const [end, setEnd] = useState(sameTimeAs ? inTz(sameTimeAs.endUtc).toFormat('HH:mm') : '17:00');
  const [positionId, setPositionId] = useState(sameTimeAs?.positionId ?? '');
  const [busy, setBusy] = useState(false);
  // Positions come with the templates; a business with none just doesn't see the field.
  const templates = useQuery({ queryKey: ['templates'], queryFn: () => api<{ positions: Position[] }>('/templates') });
  const positions = (templates.data?.positions ?? []).filter((p) => p.active || p.id === positionId);

  const overnight = !!start && !!end && toMinutes(end) <= toMinutes(start);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const startUtc = localWallToUtc(date, toMinutes(start));
      // An end time at or before the start runs past midnight into the next day.
      const endUtc = localWallToUtc(overnight ? addDays(date, 1) : date, toMinutes(end));
      const shift = await api<Shift>('/shifts', {
        method: 'POST',
        json: {
          name: name.trim(),
          startUtc: startUtc.toISOString(),
          endUtc: endUtc.toISOString(),
          positionId: positionId || null,
          breakMinutes: sameTimeAs?.breakMinutes ?? 0,
        },
      });
      toast('success', 'Shift added');
      await qc.invalidateQueries();
      onCreated(shift);
    } catch (err) {
      toast('error', errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={sameTimeAs ? 'Add a shift at the same time' : 'Add a shift'} onClose={onClose}>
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
        {sameTimeAs && (
          <p className="muted">
            This adds a second shift that runs alongside {sameTimeAs.name}. {sameTimeAs.name} itself stays as it is. If you just need more
            people on {sameTimeAs.name}, add them to it instead.
          </p>
        )}
        <p className="muted">Past days are fine: use this to record who worked a day that had no shift.</p>
        <div style={{ display: 'flex', gap: 8 }}>
          <button type="submit" disabled={busy || !name.trim()}>Add shift</button>
          <button type="button" className="secondary" onClick={onClose}>Cancel</button>
        </div>
      </form>
    </Modal>
  );
}
