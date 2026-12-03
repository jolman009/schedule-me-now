import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import type { Shift } from '../types';
import { addDays, localWallToUtc } from '../time';
import { Modal, errorText, useUi } from './ui';

const toMinutes = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
};

/**
 * Add a one-off shift on any day, past or future, e.g. to record who actually
 * worked on a day that had nothing scheduled. The new shift opens right away
 * so workers can be added to it.
 */
export function AddShiftDialog({ defaultDate, onClose, onCreated }: { defaultDate: string; onClose: () => void; onCreated: (s: Shift) => void }) {
  const qc = useQueryClient();
  const { toast } = useUi();
  const [name, setName] = useState('Extra shift');
  const [date, setDate] = useState(defaultDate);
  const [start, setStart] = useState('09:00');
  const [end, setEnd] = useState('17:00');
  const [busy, setBusy] = useState(false);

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
        json: { name: name.trim(), startUtc: startUtc.toISOString(), endUtc: endUtc.toISOString() },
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
    <Modal title="Add a shift" onClose={onClose}>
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
        {overnight && <p className="muted">Ends the next day (runs past midnight).</p>}
        <p className="muted">Past days are fine: use this to record who worked a day that had no shift.</p>
        <div style={{ display: 'flex', gap: 8 }}>
          <button type="submit" disabled={busy || !name.trim()}>Add shift</button>
          <button type="button" className="secondary" onClick={onClose}>Cancel</button>
        </div>
      </form>
    </Modal>
  );
}
