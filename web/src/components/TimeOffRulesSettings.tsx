import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { DateTime } from 'luxon';
import { api } from '../api';
import { errorText, useUi } from './ui';

const TYPES = ['VACATION', 'SICK', 'PERSONAL', 'BEREAVEMENT', 'OTHER'] as const;
type LeaveType = (typeof TYPES)[number];
const LABEL: Record<LeaveType, string> = { VACATION: 'Vacation', SICK: 'Sick', PERSONAL: 'Personal', BEREAVEMENT: 'Bereavement', OTHER: 'Other' };
/** Sick and bereavement leave can't be planned, so notice and no-time-off dates never apply. */
const UNPLANNED: LeaveType[] = ['SICK', 'BEREAVEMENT'];

interface Blackout { start: string; end: string; label: string }
interface TimeOffRules {
  allowances: Record<LeaveType, number | null>;
  noticeDays: Record<LeaveType, number>;
  countDays: 'all' | 'weekdays';
  blackouts: Blackout[];
}

/**
 * Time-off rules: days per year for each type, notice needed, and no-time-off dates. They
 * only warn, on the Time off and Needs attention pages and in the worker app; approving is
 * always possible.
 */
export function TimeOffRulesSettings() {
  const { toast } = useUi();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['time-off-rules'], queryFn: () => api<TimeOffRules>('/admin/time-off-rules') });
  const [rules, setRules] = useState<TimeOffRules | null>(null);
  const [draft, setDraft] = useState<Blackout>({ start: '', end: '', label: '' });
  useEffect(() => { if (q.data) setRules(q.data); }, [q.data]);
  if (!rules) return null;

  const changed = JSON.stringify(rules) !== JSON.stringify(q.data);
  const setAllowance = (t: LeaveType, v: string) =>
    setRules({ ...rules, allowances: { ...rules.allowances, [t]: v === '' ? null : Math.max(0, Math.min(366, Math.round(Number(v)))) } });
  const setNotice = (t: LeaveType, v: string) =>
    setRules({ ...rules, noticeDays: { ...rules.noticeDays, [t]: v === '' ? 0 : Math.max(0, Math.min(365, Math.round(Number(v)))) } });

  const save = async (next = rules) => {
    try {
      const saved = await api<TimeOffRules>('/admin/time-off-rules', { method: 'PUT', json: next });
      setRules(saved);
      qc.setQueryData(['time-off-rules'], saved);
      void qc.invalidateQueries({ queryKey: ['time-off'] });
      void qc.invalidateQueries({ queryKey: ['attention'] });
      toast('success', 'Time-off rules saved');
    } catch (e) {
      toast('error', errorText(e));
    }
  };
  const addBlackout = (e: React.FormEvent) => {
    e.preventDefault();
    const end = draft.end || draft.start;
    setRules({ ...rules, blackouts: [...rules.blackouts, { ...draft, end, label: draft.label.trim() }].sort((a, b) => a.start.localeCompare(b.start)) });
    setDraft({ start: '', end: '', label: '' });
  };
  const fmt = (d: string) => DateTime.fromISO(d).toFormat('ccc LLL d, yyyy');

  return (
    <>
      <h2>Time-off rules</h2>
      <div className="card" style={{ maxWidth: 640 }}>
        <p className="muted" style={{ marginTop: 0 }}>
          These only warn. A request that goes over a balance, comes at short notice or falls on a no-time-off date is flagged on the
          Time off and Needs attention pages, and the worker sees the same warning in the app before sending it. You can still approve it.
        </p>
        <div className="table-wrap">
          <table>
            <thead>
              <tr><th>Type</th><th>Days per year</th><th>Notice needed (days)</th></tr>
            </thead>
            <tbody>
              {TYPES.map((t) => (
                <tr key={t}>
                  <td>{LABEL[t]}</td>
                  <td>
                    <input
                      type="number" min={0} max={366} inputMode="numeric" placeholder="No limit"
                      aria-label={`${LABEL[t]} days per year`}
                      value={rules.allowances[t] ?? ''}
                      onChange={(e) => setAllowance(t, e.target.value)}
                      style={{ width: '8em' }}
                    />
                  </td>
                  <td>
                    {UNPLANNED.includes(t) ? (
                      <span className="muted">Never needed</span>
                    ) : (
                      <input
                        type="number" min={0} max={365} inputMode="numeric"
                        aria-label={`${LABEL[t]} notice needed in days`}
                        value={rules.noticeDays[t] || ''}
                        placeholder="None"
                        onChange={(e) => setNotice(t, e.target.value)}
                        style={{ width: '8em' }}
                      />
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="muted" style={{ fontSize: '0.85rem' }}>Leave “Days per year” empty for no limit. Balances start again each January 1.</p>
        <div className="field">
          <label htmlFor="count-days">Days that count against a balance</label>
          <select id="count-days" value={rules.countDays} onChange={(e) => setRules({ ...rules, countDays: e.target.value as TimeOffRules['countDays'] })}>
            <option value="all">Every day, weekends included (shifts run every day)</option>
            <option value="weekdays">Monday to Friday only</option>
          </select>
        </div>

        <h3 style={{ marginBottom: 4 }}>No-time-off dates</h3>
        <p className="muted" style={{ marginTop: 0 }}>Busy periods when vacation and personal time off are flagged. Sick and bereavement leave never are.</p>
        <form onSubmit={addBlackout} style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'flex-end', marginBottom: 12 }}>
          <div className="field" style={{ margin: 0 }}>
            <label htmlFor="bo-start">First day</label>
            <input id="bo-start" type="date" value={draft.start} required onChange={(e) => setDraft({ ...draft, start: e.target.value })} />
          </div>
          <div className="field" style={{ margin: 0 }}>
            <label htmlFor="bo-end">Last day</label>
            <input id="bo-end" type="date" value={draft.end} min={draft.start || undefined} onChange={(e) => setDraft({ ...draft, end: e.target.value })} />
          </div>
          <div className="field" style={{ margin: 0, flex: 1, minWidth: 140 }}>
            <label htmlFor="bo-label">Period name</label>
            <input id="bo-label" value={draft.label} maxLength={60} placeholder="e.g. Holiday rush" onChange={(e) => setDraft({ ...draft, label: e.target.value })} style={{ width: '100%' }} />
          </div>
          <button type="submit" className="secondary" disabled={!draft.start || (!!draft.end && draft.end < draft.start)}>Add dates</button>
        </form>
        {rules.blackouts.length === 0 ? (
          <p className="muted">None.</p>
        ) : (
          <ul className="fill-list" style={{ marginBottom: 12 }}>
            {rules.blackouts.map((b, i) => (
              <li key={`${b.start}-${b.end}-${i}`} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span style={{ flex: 1 }}>
                  <strong>{b.label || 'No time off'}</strong>: {b.start === b.end ? fmt(b.start) : `${fmt(b.start)} to ${fmt(b.end)}`}
                </span>
                <button
                  className="small secondary"
                  aria-label={`Remove ${b.label || 'these dates'}`}
                  onClick={() => setRules({ ...rules, blackouts: rules.blackouts.filter((_, j) => j !== i) })}
                >
                  Remove
                </button>
              </li>
            ))}
          </ul>
        )}
        <button onClick={() => void save()} disabled={!changed}>Save time-off rules</button>
      </div>
    </>
  );
}
