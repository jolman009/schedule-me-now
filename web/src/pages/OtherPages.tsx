import { FormEvent, useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Navigate, useSearchParams } from 'react-router-dom';
import { DateTime } from 'luxon';
import { EARLY_START_LABEL, addDays, fmtRange, weekStartMonday, WorkerWeekReport } from '@shift/core';
import { api, downloadUrl, GapWithLabel } from '../api';
import { useAuth } from '../auth';
import type { RulesConfig, EarlyStartInfo } from '../types';
import { SITE_TZ, calendarWeekRange, currentMonday, fmt, hours, scheduleWeekRange } from '../time';
import { errorText, useUi } from '../components/ui';

// ---------- Login ----------
export function LoginPage() {
  const { user, login } = useAuth();
  const [email, setEmail] = useState('supervisor@example.com');
  const [password, setPassword] = useState('password123');
  const [error, setError] = useState('');
  const [notice] = useState(() => {
    try {
      const r = sessionStorage.getItem('signed-out-reason');
      sessionStorage.removeItem('signed-out-reason');
      return r;
    } catch {
      return null;
    }
  });
  if (user) return <Navigate to="/" replace />;
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    try {
      await login(email, password);
    } catch (err) {
      setError(errorText(err));
    }
  };
  return (
    <div className="login card">
      <h1>Sign in</h1>
      {notice && <p className="issue warning" role="status">{notice}</p>}
      <form onSubmit={submit}>
        <div className="field"><label htmlFor="em">Email</label><input id="em" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} style={{ width: '100%' }} /></div>
        <div className="field"><label htmlFor="pw">Password</label><input id="pw" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} style={{ width: '100%' }} /></div>
        {error && <p className="issue error" role="alert">{error}</p>}
        <button type="submit" style={{ width: '100%', justifyContent: 'center' }}>Sign in</button>
      </form>
      <p className="muted" style={{ fontSize: '0.9rem' }}>
        Demo: <code>supervisor@example.com</code> (can edit) or a worker such as <code>ben@example.com</code> (read-only). Password <code>password123</code>.
      </p>
    </div>
  );
}

// ---------- Reports ----------
interface WeeklyReport {
  week: string; from: string; to: string; coveragePct: number; fullyCovered: boolean; gaps: GapWithLabel[];
  totalEarlyStartHours: number; openShifts: number; workers: WorkerWeekReport[];
}

export function ReportsPage() {
  const [params, setParams] = useSearchParams();
  const week = weekStartMonday(params.get('week') ?? currentMonday(), SITE_TZ);
  const q = useQuery({ queryKey: ['report', week], queryFn: () => api<WeeklyReport>(`/reports/weekly?week=${week}`) });
  const r = q.data;
  const range = scheduleWeekRange(week);
  return (
    <>
      <div className="toolbar">
        <h1 style={{ margin: 0, marginRight: 'auto' }}>Weekly report · {DateTime.fromISO(week).toFormat('LLL d, yyyy')}</h1>
        <button className="secondary" onClick={() => setParams({ week: addDays(week, -7) })}>← Prev</button>
        <button className="secondary" onClick={() => setParams({ week: addDays(week, 7) })}>Next →</button>
        <a className="btn secondary" href={downloadUrl('/reports/export/pdf', range)}>PDF</a>
        <a className="btn secondary" href={downloadUrl('/reports/export/csv', range)}>CSV</a>
      </div>
      {r && (
        <>
          <div className="grid-2" style={{ marginBottom: 16 }}>
            <div className="card"><div className="muted">Coverage (target 100%)</div><div className={`coverage-pct ${r.fullyCovered ? 'full' : 'partial'}`}>{r.coveragePct}% coverage</div></div>
            <div className="card"><div className="muted">Open shifts</div><strong style={{ fontSize: '1.4rem' }}>{r.openShifts}</strong></div>
            <div className="card"><div className="muted">Early-start hours ({EARLY_START_LABEL})</div><strong style={{ fontSize: '1.4rem' }}>{r.totalEarlyStartHours}h</strong></div>
            <div className="card"><div className="muted">Overtime risk</div><strong style={{ fontSize: '1.4rem' }}>{r.workers.filter((w) => w.risk !== 'ok').length} workers</strong></div>
          </div>
          {r.gaps.length > 0 && (
            <div className="gap-alert" role="alert"><span className="gap-word">GAP</span><ul>{r.gaps.map((g) => <li key={g.start}>{g.label.replace(/^GAP /, '')} ({hours(g.minutes)})</li>)}</ul></div>
          )}
          <div className="table-wrap">
            <table>
              <thead><tr><th>Worker</th><th>Shifts</th><th>Hours</th><th>Max</th><th>Overtime (&gt;40h)</th><th>Early-start hours</th><th>Risk</th></tr></thead>
              <tbody>
                {r.workers.map((w) => (
                  <tr key={w.workerId}>
                    <td>{w.workerName}</td><td>{w.shifts}</td><td>{w.hours}</td><td>{w.maxWeeklyHours}</td><td>{w.overtimeHours || '—'}</td>
                    <td>{w.earlyStartHours ? <span className="badge early">{w.earlyStartHours}h — pay/overtime review</span> : '—'}</td>
                    <td><span className={`badge ${w.risk === 'ok' ? 'ok' : w.risk === 'at-risk' ? 'warn' : 'danger'}`}>{w.risk === 'ok' ? 'OK' : w.risk === 'at-risk' ? 'At risk' : 'Overtime'}</span></td>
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

// ---------- Activity: audit log + stubbed notifications ----------
interface AuditRow { id: string; userEmail: string; action: string; summary: string; createdAt: string }
interface NoteRow { id: string; channel: string; recipient: string; subject: string; body: string; kind: string; status: string; createdAt: string }

export function ActivityPage() {
  const [tab, setTab] = useState<'audit' | 'notifications'>('audit');
  const audit = useQuery({ queryKey: ['audit'], queryFn: () => api<AuditRow[]>('/admin/audit'), enabled: tab === 'audit' });
  const notes = useQuery({ queryKey: ['notifications'], queryFn: () => api<NoteRow[]>('/admin/notifications'), enabled: tab === 'notifications' });
  return (
    <>
      <div className="toolbar">
        <h1 style={{ margin: 0, marginRight: 'auto' }}>Activity</h1>
        <div className="segmented" role="group" aria-label="Activity type">
          <button aria-pressed={tab === 'audit'} onClick={() => setTab('audit')}>Audit log</button>
          <button aria-pressed={tab === 'notifications'} onClick={() => setTab('notifications')}>Notifications</button>
        </div>
      </div>
      {tab === 'audit' ? (
        <div className="table-wrap">
          <table>
            <thead><tr><th>When</th><th>Who</th><th>Action</th><th>What changed</th></tr></thead>
            <tbody>{(audit.data ?? []).map((a) => <tr key={a.id}><td>{fmt(a.createdAt)}</td><td>{a.userEmail}</td><td><code>{a.action}</code></td><td>{a.summary}</td></tr>)}</tbody>
          </table>
        </div>
      ) : (
        <>
          <p className="muted">Email/SMS are stubbed: messages are recorded here (and printed in the server console) instead of being sent.</p>
          <div className="table-wrap">
            <table>
              <thead><tr><th>When</th><th>Channel</th><th>To</th><th>Type</th><th>Message</th></tr></thead>
              <tbody>{(notes.data ?? []).map((n) => <tr key={n.id}><td>{fmt(n.createdAt)}</td><td>{n.channel}</td><td>{n.recipient}</td><td><span className="badge">{n.kind}</span></td><td><strong>{n.subject}</strong><br />{n.body}</td></tr>)}</tbody>
            </table>
          </div>
        </>
      )}
    </>
  );
}

// ---------- Settings ----------
export function SettingsPage() {
  const q = useQuery({ queryKey: ['settings'], queryFn: () => api<RulesConfig>('/admin/settings') });
  const [rules, setRules] = useState<RulesConfig | null>(null);
  const qc = useQueryClient();
  const { toast } = useUi();
  useEffect(() => { if (q.data) setRules(q.data); }, [q.data]);
  if (!rules) return <p>Loading…</p>;
  const set = (p: Partial<RulesConfig>) => setRules({ ...rules, ...p });
  const save = async () => {
    try {
      await api('/admin/settings', { method: 'PUT', json: rules });
      qc.invalidateQueries();
      toast('success', 'Rules saved');
    } catch (e) {
      toast('error', errorText(e));
    }
  };
  return (
    <>
      <h1>Validation rules</h1>
      <div className="card" style={{ maxWidth: 640 }}>
        <div className="field">
          <label htmlFor="gp">When a change would create a coverage gap</label>
          <select id="gp" value={rules.gapPolicy} onChange={(e) => set({ gapPolicy: e.target.value as RulesConfig['gapPolicy'] })}>
            <option value="warn">Warn and require confirmation</option>
            <option value="block">Block the change</option>
          </select>
        </div>
        <div className="field">
          <label><input type="checkbox" checked={rules.noDoubleBooking} onChange={(e) => set({ noDoubleBooking: e.target.checked })} style={{ minHeight: 0, marginRight: 6 }} />Block double-booking</label>
        </div>
        <div className="field">
          <label><input type="checkbox" checked={rules.enforceAvailability} onChange={(e) => set({ enforceAvailability: e.target.checked })} style={{ minHeight: 0, marginRight: 6 }} />Enforce worker availability</label>
        </div>
        <div className="grid-2">
          <div className="field"><label htmlFor="mr">Minimum rest between shifts (hours)</label><input id="mr" type="number" min={0} max={48} value={rules.minRestHours} onChange={(e) => set({ minRestHours: Number(e.target.value) })} /></div>
          <div className="field"><label htmlFor="mrs">Rest violation is</label>
            <select id="mrs" value={rules.minRestSeverity} onChange={(e) => set({ minRestSeverity: e.target.value as 'error' | 'warning' })}><option value="error">Blocking</option><option value="warning">Warning</option></select></div>
          <div className="field"><label htmlFor="ot">Overtime warning above (hours/week)</label><input id="ot" type="number" min={1} max={168} value={rules.overtimeWeeklyHours} onChange={(e) => set({ overtimeWeeklyHours: Number(e.target.value) })} /></div>
          <div className="field"><label htmlFor="cn">Max consecutive nights</label><input id="cn" type="number" min={1} max={14} value={rules.maxConsecutiveNights} onChange={(e) => set({ maxConsecutiveNights: Number(e.target.value) })} /></div>
          <div className="field"><label htmlFor="cns">Too many nights is</label>
            <select id="cns" value={rules.consecutiveNightsSeverity} onChange={(e) => set({ consecutiveNightsSeverity: e.target.value as 'error' | 'warning' })}><option value="warning">Warning</option><option value="error">Blocking</option></select></div>
        </div>
        <button onClick={save}>Save rules</button>
      </div>
    </>
  );
}

// ---------- Worker read-only view ----------
interface MyAssignment {
  id: string; status: string; actualStartUtc: string | null; actualEndUtc: string | null;
  shift: { id: string; name: string; localDate: string; startUtc: string; endUtc: string };
}

export function MyShiftsPage() {
  const [params, setParams] = useSearchParams();
  const week = weekStartMonday(params.get('week') ?? currentMonday(), SITE_TZ);
  const range = calendarWeekRange(week);
  const q = useQuery({
    queryKey: ['me', week],
    queryFn: () => api<{ assignments: MyAssignment[]; earlyStarts: EarlyStartInfo[] }>(`/me/shifts?${new URLSearchParams(range)}`),
  });
  const list = (q.data?.assignments ?? []).filter((a) => a.shift.startUtc < range.to && a.shift.endUtc > range.from);
  return (
    <>
      <div className="toolbar">
        <h1 style={{ margin: 0, marginRight: 'auto' }}>My shifts · week of {DateTime.fromISO(week).toFormat('LLL d')}</h1>
        <button className="secondary" onClick={() => setParams({ week: addDays(week, -7) })}>← Prev</button>
        <button className="secondary" onClick={() => setParams({ week: addDays(week, 7) })}>Next →</button>
        <a className="btn secondary" href={downloadUrl('/reports/export/ics', range)}>Add to calendar (ICS)</a>
      </div>
      <p className="muted">Read-only. Contact your supervisor to change a shift. Times are America/Chicago.</p>
      {list.length === 0 && <p>No shifts this week.</p>}
      <ul style={{ listStyle: 'none', padding: 0 }}>
        {list.map((a) => {
          const early = q.data!.earlyStarts.find((e) => e.assignmentId === a.id);
          return (
            <li key={a.id} className="card" style={{ marginBottom: 8 }}>
              <strong>{a.shift.name}</strong> {a.status === 'CALLED_OUT' && <span className="badge warn">Called out</span>}
              <div>{fmtRange(new Date(a.shift.startUtc), new Date(a.shift.endUtc))}</div>
              {early && (
                <div><span className="badge early">⏰ Starts early: {fmtRange(early.start, early.end)} — {hours(early.minutes)} {EARLY_START_LABEL}</span></div>
              )}
            </li>
          );
        })}
      </ul>
    </>
  );
}
