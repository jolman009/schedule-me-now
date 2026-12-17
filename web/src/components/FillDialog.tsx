import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import { fmt, fmtRange, fmtTime } from '../time';
import { Modal, errorText, useUi } from './ui';

interface SpotInfo {
  shiftId: string;
  shiftName: string;
  localDate: string;
  startUtc: string;
  endUtc: string;
}
export interface FillPick extends SpotInfo {
  workerId: string;
  workerName: string;
  reason: string;
}
export interface FillGap extends SpotInfo {
  missing: number;
  reason: string;
}
interface Preview {
  picks: FillPick[];
  unfilled: FillGap[];
}
interface SaveResult {
  saved: number;
  skipped: { shiftId: string; workerId: string; reason: string }[];
}

const keyOf = (p: { shiftId: string; workerId: string }) => `${p.shiftId}:${p.workerId}`;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * Fill open shifts: shows who would go on each open spot and why, lets the owner untick any
 * pick, and saves the rest. Nothing is saved until "Save".
 */
export function FillDialog({ from, to, period, onClose }: { from: string; to: string; period: string; onClose: () => void }) {
  const { toast } = useUi();
  const qc = useQueryClient();
  const preview = useQuery({
    queryKey: ['autofill', from, to],
    queryFn: () => api<Preview>(`/autofill?${new URLSearchParams({ from, to })}`),
    staleTime: 0,
    gcTime: 0,
  });
  const [unticked, setUnticked] = useState<Set<string>>(new Set());
  const [saving, setSaving] = useState(false);

  const picks = preview.data?.picks ?? [];
  const unfilled = preview.data?.unfilled ?? [];
  const kept = picks.filter((p) => !unticked.has(keyOf(p)));
  const byDay = useMemo(() => {
    const days = new Map<string, FillPick[]>();
    for (const p of picks) days.set(p.localDate, [...(days.get(p.localDate) ?? []), p]);
    return [...days.entries()];
  }, [picks]);

  const toggle = (p: FillPick) =>
    setUnticked((prev) => {
      const next = new Set(prev);
      if (next.has(keyOf(p))) next.delete(keyOf(p));
      else next.add(keyOf(p));
      return next;
    });

  const save = async () => {
    setSaving(true);
    try {
      const r = await api<SaveResult>('/autofill', {
        method: 'POST',
        json: { picks: kept.map((p) => ({ shiftId: p.shiftId, workerId: p.workerId })) },
      });
      if (r.saved) toast('success', `Filled ${plural(r.saved, 'spot')}`);
      const names = new Map(picks.map((p) => [keyOf(p), `${p.workerName} on ${p.shiftName} (${fmt(p.startUtc, 'ccc LLL d')})`]));
      for (const s of r.skipped.slice(0, 3)) toast('warning', `Not saved: ${names.get(keyOf(s)) ?? 'a pick'}. ${s.reason}`);
      if (r.skipped.length > 3) toast('warning', `${r.skipped.length - 3} more picks were not saved because the schedule changed`);
      qc.invalidateQueries();
      onClose();
    } catch (e) {
      toast('error', errorText(e));
      setSaving(false);
    }
  };

  return (
    <Modal title={`Fill open shifts: ${period}`} onClose={onClose}>
      {preview.isLoading && <p>Finding people for the open spots…</p>}
      {preview.error && <p className="issue error">{errorText(preview.error)}</p>}
      {preview.data && (
        <>
          {!picks.length && !unfilled.length ? (
            <p>Every shift that hasn't started yet already has all its people.</p>
          ) : (
            <p className="muted" style={{ marginTop: 0 }}>
              Each pick follows every scheduling rule and gives nobody overtime or short rest. Hardest spots are filled
              first. Untick anyone you don't want, then save.
            </p>
          )}

          {byDay.length > 0 && (
            <section aria-label="Picks">
              <h3 style={{ marginBottom: 4 }}>{plural(picks.length, 'spot')} can be filled</h3>
              {byDay.map(([day, list]) => (
                <div key={day} className="fill-day">
                  <h4>{fmt(list[0].startUtc, 'cccc LLL d')}</h4>
                  <ul className="fill-list">
                    {list.map((p) => (
                      <li key={keyOf(p)}>
                        <label>
                          <input type="checkbox" checked={!unticked.has(keyOf(p))} onChange={() => toggle(p)} />
                          <span>
                            <strong>{p.workerName}</strong> on {p.shiftName}, {fmtTime(p.startUtc)} – {fmtTime(p.endUtc)}
                            <span className="fill-reason">{p.reason}</span>
                          </span>
                        </label>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </section>
          )}

          {unfilled.length > 0 && (
            <section aria-label="Can't fill">
              <h3 style={{ marginBottom: 4 }}>{plural(unfilled.reduce((n, g) => n + g.missing, 0), 'spot')} can't be filled</h3>
              <ul className="fill-list">
                {unfilled.map((g) => (
                  <li key={g.shiftId}>
                    <span>
                      {g.shiftName}, {fmtRange(new Date(g.startUtc), new Date(g.endUtc))}
                      {g.missing > 1 ? ` (${g.missing} people short)` : ''}
                      <span className="fill-reason">{g.reason}</span>
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          <div className="row" style={{ marginTop: 16 }}>
            {picks.length > 0 && (
              <button onClick={save} disabled={saving || !kept.length}>
                {saving ? 'Saving…' : `Save ${plural(kept.length, 'pick')}`}
              </button>
            )}
            <button className="secondary" onClick={onClose}>
              {picks.length ? 'Cancel' : 'Close'}
            </button>
          </div>
        </>
      )}
    </Modal>
  );
}
