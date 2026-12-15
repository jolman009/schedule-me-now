import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { DateTime } from 'luxon';
import { EARLY_START_LABEL, WorkerWeekReport, formatMoney } from '@shift/core';
import { api, GapWithLabel } from '../api';
import { useAuth } from '../auth';
import type { RulesConfig, EarlyStartInfo, Holiday } from '../types';
import { addDays, calendarWeekRange, currentWeekStart, fmt, fmtRange, getTz, hours, scheduleWeekRange, weekStartOf } from '../time';
import { WeekStartSelect } from '../components/WeekStartSelect';
import { WorkerEarningsReport } from './EarningsReport';
import { DownloadButton, errorText, useUi } from '../components/ui';

// ---------- Reports ----------
interface WeeklyReport {
  week: string; from: string; to: string; coveragePct: number; fullyCovered: boolean; gaps: GapWithLabel[];
  totalEarlyStartHours: number; openShifts: number; totalPayCents: number | null;
  workers: (WorkerWeekReport & { regularHours: number; premiumHours: number; holidayHours: number; payCents: number | null; missingWage: boolean })[];
}

export function ReportsPage() {
  const [params, setParams] = useSearchParams();
  const week = weekStartOf(params.get('week') ?? currentWeekStart());
  const tab = params.get('tab') === 'earnings' ? 'earnings' : 'team';
  const workerId = params.get('worker');
  const go = (p: Record<string, string>) =>
    setParams({ week, ...(tab === 'earnings' ? { tab } : {}), ...(workerId ? { worker: workerId } : {}), ...p });
  const q = useQuery({ queryKey: ['report', week], queryFn: () => api<WeeklyReport>(`/reports/weekly?week=${week}`), enabled: tab === 'team' });
  const r = q.data;
  const range = scheduleWeekRange(week);
  return (
    <>
      <div className="toolbar">
        <h1 style={{ margin: 0, marginRight: 'auto' }}>Weekly report · {DateTime.fromISO(week).toFormat('LLL d, yyyy')}</h1>
        <div className="segmented no-print" role="group" aria-label="Report">
          <button aria-pressed={tab === 'team'} onClick={() => setParams({ week })}>Team summary</button>
          <button aria-pressed={tab === 'earnings'} onClick={() => go({ tab: 'earnings' })}>Worker earnings</button>
        </div>
        <button className="secondary no-print" onClick={() => go({ week: addDays(week, -7) })}>← Prev</button>
        <button className="secondary no-print" onClick={() => go({ week: addDays(week, 7) })}>Next →</button>
        <DownloadButton className="secondary no-print" path="/reports/export/pdf" params={range}>PDF</DownloadButton>
        <DownloadButton className="secondary no-print" path="/reports/export/csv" params={range}>CSV</DownloadButton>
      </div>
      {tab === 'earnings' && <WorkerEarningsReport week={week} workerId={workerId} onWorker={(id) => go({ tab: 'earnings', worker: id })} />}
      {tab === 'team' && r && (
        <>
          <div className="grid-2" style={{ marginBottom: 16 }}>
            <div className="card"><div className="muted">Coverage (target 100%)</div><div className={`coverage-pct ${r.fullyCovered ? 'full' : 'partial'}`}>{r.coveragePct}% coverage</div></div>
            <div className="card"><div className="muted">Open shifts</div><strong style={{ fontSize: '1.4rem' }}>{r.openShifts}</strong></div>
            <div className="card"><div className="muted">Early-start hours ({EARLY_START_LABEL})</div><strong style={{ fontSize: '1.4rem' }}>{r.totalEarlyStartHours}h</strong></div>
            <div className="card"><div className="muted">Overtime risk</div><strong style={{ fontSize: '1.4rem' }}>{r.workers.filter((w) => w.risk !== 'ok').length} workers</strong></div>
            <div className="card">
              <div className="muted">Earnings this week</div>
              <strong style={{ fontSize: '1.4rem' }}>{r.totalPayCents == null ? '—' : formatMoney(r.totalPayCents)}</strong>
              {r.workers.some((w) => w.missingWage) && <div className="muted" style={{ fontSize: '0.85rem' }}>Some workers have no hourly wage yet (set it on the Workers page).</div>}
            </div>
          </div>
          {r.gaps.length > 0 && (
            <div className="gap-alert" role="alert"><span className="gap-word">GAP</span><ul>{r.gaps.map((g) => <li key={g.start}>{g.label.replace(/^GAP /, '')} ({hours(g.minutes)})</li>)}</ul></div>
          )}
          <div className="table-wrap">
            <table>
              <thead><tr><th>Worker</th><th>Shifts</th><th>Hours</th><th>Max</th><th>Overtime (&gt;40h)</th><th>Holiday hours</th><th>Paid at 1.5×</th><th>Earnings</th><th>Early-start hours</th><th>Risk</th></tr></thead>
              <tbody>
                {r.workers.map((w) => (
                  <tr key={w.workerId}>
                    <td>{w.workerName}</td><td>{w.shifts}</td><td>{w.hours}</td><td>{w.maxWeeklyHours}</td><td>{w.overtimeHours || '—'}</td>
                    <td>{w.holidayHours || '—'}</td><td>{w.premiumHours || '—'}</td>
                    <td>{w.payCents == null ? (w.shifts ? <span className="muted">No wage set</span> : '—') : <>{formatMoney(w.payCents)}{w.missingWage && <span className="muted"> + shifts with no wage</span>}</>}</td>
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
/** Business name and time zone (every date and time in the app uses this zone). */
function BusinessSettings() {
  const { refreshMe } = useAuth();
  const { toast } = useUi();
  const q = useQuery({ queryKey: ['business'], queryFn: () => api<{ name: string; timezone: string; weekStartsOn: number }>('/admin/business') });
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [timezone, setTimezone] = useState('');
  const [weekStartsOn, setWeekStartsOn] = useState(7);
  useEffect(() => {
    if (q.data) {
      setName(q.data.name);
      setTimezone(q.data.timezone);
      setWeekStartsOn(q.data.weekStartsOn);
    }
  }, [q.data]);
  const zones = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.('timeZone') ?? [timezone];
  if (!q.data) return <p>Loading…</p>;
  const changed = name.trim() !== q.data.name || timezone !== q.data.timezone || weekStartsOn !== q.data.weekStartsOn;
  const save = async () => {
    try {
      await api('/admin/business', { method: 'PUT', json: { name: name.trim(), timezone, weekStartsOn } });
      await refreshMe(); // header name, time zone and week start update everywhere
      await q.refetch();
      await qc.invalidateQueries(); // weekly hours and reports follow the new week
      toast('success', 'Business settings saved');
    } catch (e) {
      toast('error', errorText(e));
    }
  };
  return (
    <section className="card" style={{ maxWidth: 640, marginBottom: 16 }} aria-labelledby="biz-h">
      <h2 id="biz-h" style={{ marginTop: 0 }}>Business</h2>
      <div className="field">
        <label htmlFor="biz-name">Business name</label>
        <input id="biz-name" value={name} onChange={(e) => setName(e.target.value)} style={{ width: '100%' }} />
      </div>
      <div className="field">
        <label htmlFor="biz-tz">Time zone</label>
        <select id="biz-tz" value={timezone} onChange={(e) => setTimezone(e.target.value)} style={{ width: '100%' }}>
          {(zones.includes(timezone) ? zones : [timezone, ...zones]).map((z) => (
            <option key={z} value={z}>{z.replace(/_/g, ' ')}</option>
          ))}
        </select>
        <p className="muted" style={{ fontSize: '0.9rem', margin: '4px 0 0' }}>
          Changing it moves how existing shifts are shown, not when they happen. Shifts generated afterwards follow the new zone.
        </p>
      </div>
      <div className="field">
        <label htmlFor="biz-week">Week starts on</label>
        <WeekStartSelect id="biz-week" value={weekStartsOn} onChange={setWeekStartsOn} />
        <p className="muted" style={{ fontSize: '0.9rem', margin: '4px 0 0' }}>
          The first column of the calendar, and the 7 days used for weekly hours and overtime. Existing shifts stay where they are.
        </p>
      </div>
      <button onClick={save} disabled={!changed || !name.trim()}>Save business settings</button>
    </section>
  );
}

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
      <h1>Settings</h1>
      <BusinessSettings />
      <h2>Validation rules</h2>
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
          <div className="field"><label htmlFor="ot">Overtime (paid at 1.5×) above (hours/week)</label><input id="ot" type="number" min={1} max={168} value={rules.overtimeWeeklyHours} onChange={(e) => set({ overtimeWeeklyHours: Number(e.target.value) })} /></div>
          <div className="field"><label htmlFor="cn">Max consecutive nights</label><input id="cn" type="number" min={1} max={14} value={rules.maxConsecutiveNights} onChange={(e) => set({ maxConsecutiveNights: Number(e.target.value) })} /></div>
          <div className="field"><label htmlFor="cns">Too many nights is</label>
            <select id="cns" value={rules.consecutiveNightsSeverity} onChange={(e) => set({ consecutiveNightsSeverity: e.target.value as 'error' | 'warning' })}><option value="warning">Warning</option><option value="error">Blocking</option></select></div>
        </div>
        <button onClick={save}>Save rules</button>
      </div>
      <HolidaySettings />
    </>
  );
}

/** Paid holidays: every hour worked on one of these dates is paid at time and a half. */
function HolidaySettings() {
  const { toast } = useUi();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['holidays'], queryFn: () => api<Holiday[]>('/admin/holidays') });
  const [date, setDate] = useState('');
  const [name, setName] = useState('');
  const thisYear = DateTime.now().year;
  const years = [...new Set((q.data ?? []).map((h) => Number(h.date.slice(0, 4))))];
  const nextMissing = [thisYear, thisYear + 1, thisYear + 2].find((y) => !years.includes(y)) ?? Math.max(...years, thisYear) + 1;
  const [showPast, setShowPast] = useState(false);
  const today = DateTime.now().toISODate()!;
  const list = (q.data ?? []).filter((h) => showPast || h.date >= today.slice(0, 4) + '-01-01');

  const call = async (fn: () => Promise<unknown>, ok: string) => {
    try {
      await fn();
      await qc.invalidateQueries(); // earnings on shifts and reports follow
      toast('success', ok);
    } catch (e) {
      toast('error', errorText(e));
    }
  };
  const add = (e: React.FormEvent) => {
    e.preventDefault();
    call(() => api('/admin/holidays', { method: 'POST', json: { date, name: name.trim() } }), `Added ${name.trim()}`).then(() => {
      setDate('');
      setName('');
    });
  };

  return (
    <>
      <h2>Paid holidays</h2>
      <div className="card" style={{ maxWidth: 640 }}>
        <p className="muted" style={{ marginTop: 0 }}>
          Hours worked on these days are paid at time and a half. Overnight shifts are split at midnight, so only the hours on the
          holiday count. An hour that is both holiday and overtime is paid once at 1.5×.
        </p>
        <form onSubmit={add} style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'flex-end', marginBottom: 12 }}>
          <div className="field" style={{ margin: 0 }}>
            <label htmlFor="hol-date">Date</label>
            <input id="hol-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} required />
          </div>
          <div className="field" style={{ margin: 0, flex: 1, minWidth: 160 }}>
            <label htmlFor="hol-name">Name</label>
            <input id="hol-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} required placeholder="e.g. Christmas Eve" style={{ width: '100%' }} />
          </div>
          <button type="submit" disabled={!date || !name.trim()}>Add holiday</button>
        </form>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
          <button className="secondary" onClick={() => call(() => api('/admin/holidays/us', { method: 'POST', json: { year: nextMissing } }), `Added US holidays for ${nextMissing}`)}>
            Add US holidays for {nextMissing}
          </button>
          <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <input type="checkbox" checked={showPast} onChange={(e) => setShowPast(e.target.checked)} style={{ minHeight: 0 }} /> Show earlier years
          </label>
        </div>
        {q.isLoading ? (
          <p>Loading…</p>
        ) : list.length === 0 ? (
          <p className="muted">No paid holidays yet.</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Date</th><th>Holiday</th><th><span className="sr-only">Remove</span></th></tr></thead>
              <tbody>
                {list.map((h) => (
                  <tr key={h.id}>
                    <td>{DateTime.fromISO(h.date).toFormat('ccc LLL d, yyyy')}</td>
                    <td>{h.name}</td>
                    <td>
                      <button className="small secondary" onClick={() => call(() => api(`/admin/holidays/${h.id}`, { method: 'DELETE' }), `Removed ${h.name}`)} aria-label={`Remove ${h.name}`}>
                        Remove
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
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
  const week = weekStartOf(params.get('week') ?? currentWeekStart());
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
        <DownloadButton path="/reports/export/ics" params={range}>Add to calendar (ICS)</DownloadButton>
      </div>
      <p className="muted">Read-only. Contact your supervisor to change a shift. Times are {getTz().replace(/_/g, ' ')}.</p>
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
