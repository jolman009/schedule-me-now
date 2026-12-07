import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { WEEKDAY_NAMES, formatMoney } from '@shift/core';
import { api } from '../api';
import type { Worker } from '../types';
import { fmt, fromInputValue, todayLocal } from '../time';
import { DateTime } from 'luxon';
import { Modal, errorText, useGapGuard, useUi } from '../components/ui';

const blank: Omit<Worker, 'id' | 'timeOff'> = {
  name: '', phone: '', email: '', maxWeeklyHours: 40, color: '#bfdbfe', active: true, notes: '', availability: [],
};

export function WorkersPage() {
  const workers = useQuery({ queryKey: ['workers'], queryFn: () => api<Worker[]>('/workers') });
  const [editing, setEditing] = useState<Partial<Worker> | null>(null);
  const [loginFor, setLoginFor] = useState<Worker | null>(null);
  const [deleting, setDeleting] = useState<Worker | null>(null);

  return (
    <>
      <div className="toolbar">
        <h1 style={{ margin: 0, marginRight: 'auto' }}>Workers</h1>
        <button onClick={() => setEditing({ ...blank })}>Add worker</button>
      </div>
      <div className="table-wrap">
        <table>
          <thead>
            <tr><th>Name</th><th>Contact</th><th>Hourly wage</th><th>Max h/week</th><th>Availability</th><th>Time off</th><th>Status</th><th>Sign-in</th><th><span className="sr-only">Actions</span></th></tr>
          </thead>
          <tbody>
            {(workers.data ?? []).map((w) => (
              <tr key={w.id}>
                <td><span aria-hidden="true" style={{ display: 'inline-block', width: 14, height: 14, background: w.color, border: '1px solid #111', marginRight: 6 }} />{w.name}</td>
                <td>{w.phone}<br />{w.email}</td>
                <td>{w.wage ? formatMoney(w.wage.cents) : <span className="muted">Not set</span>}</td>
                <td>{w.maxWeeklyHours}</td>
                <td>{w.availability.length ? w.availability.map((a) => `${WEEKDAY_NAMES[a.dayOfWeek].slice(0, 3)} ${a.startTime}–${a.endTime}`).join(', ') : 'Any time'}</td>
                <td>{w.timeOff.length ? w.timeOff.map((t) => `${fmt(t.startUtc, 'LLL d')}–${fmt(t.endUtc, 'LLL d')} ${t.reason}`).join('; ') : '—'}</td>
                <td>{w.active ? <span className="badge ok">Active</span> : <span className="badge danger">Inactive</span>}</td>
                <td>
                  {w.user ? (
                    <>
                      {w.user.email}
                      <br />
                      <span className="badge ok">Can sign in</span>
                    </>
                  ) : (
                    <span className="muted">No sign-in</span>
                  )}
                </td>
                <td>
                  <div className="row">
                    <button className="small secondary" onClick={() => setEditing(w)}>Edit</button>
                    <button className="small secondary" onClick={() => setLoginFor(w)}>
                      {w.user ? 'Sign-in…' : 'Invite to sign in'}
                    </button>
                    <button className="small danger" onClick={() => setDeleting(w)} aria-label={`Delete ${w.name}`}>
                      Delete
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {editing && <WorkerForm worker={editing} onClose={() => setEditing(null)} />}
      {loginFor && <SignInDialog worker={loginFor} onClose={() => setLoginFor(null)} />}
      {deleting && <DeleteWorkerDialog worker={deleting} onClose={() => setDeleting(null)} />}
    </>
  );
}

function WorkerForm({ worker, onClose }: { worker: Partial<Worker>; onClose: () => void }) {
  const [w, setW] = useState(worker);
  const [busy, setBusy] = useState(false);
  const [to, setTo] = useState({ start: '', end: '', reason: '' });
  const qc = useQueryClient();
  const { toast } = useUi();
  const set = (patch: Partial<Worker>) => setW((x) => ({ ...x, ...patch }));
  const avail = w.availability ?? [];
  const currentWage = worker.wage ? (worker.wage.cents / 100).toFixed(2) : '';
  const [wage, setWage] = useState(currentWage);
  const [wageFrom, setWageFrom] = useState(todayLocal());
  const [history, setHistory] = useState(worker.wageHistory ?? []);
  const wageChanged = wage.trim() !== '' && wage.trim() !== currentWage;
  const wageValid = wage.trim() === '' || (Number.isFinite(Number(wage)) && Number(wage) >= 0);

  const removeWage = async (id: string) => {
    try {
      await api(`/workers/${w.id}/wages/${id}`, { method: 'DELETE' });
      setHistory((h) => h.filter((x) => x.id !== id));
      qc.invalidateQueries();
      toast('success', 'Wage removed');
    } catch (e) {
      toast('error', errorText(e));
    }
  };

  const save = async () => {
    setBusy(true);
    try {
      const body = {
        name: w.name, phone: w.phone, email: w.email, maxWeeklyHours: Number(w.maxWeeklyHours), color: w.color, active: w.active, notes: w.notes,
        availability: avail.map(({ dayOfWeek, startTime, endTime }) => ({ dayOfWeek: Number(dayOfWeek), startTime, endTime })),
      };
      const saved = await api<Worker>(w.id ? `/workers/${w.id}` : '/workers', { method: w.id ? 'PUT' : 'POST', json: body });
      if (wageChanged) {
        await api(`/workers/${saved.id}/wage`, { method: 'PUT', json: { hourlyRate: Number(wage), effectiveFrom: wageFrom } });
      }
      toast('success', 'Worker saved');
      qc.invalidateQueries();
      onClose();
    } catch (e) {
      toast('error', errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const addTimeOff = async () => {
    try {
      await api(`/workers/${w.id}/timeoff`, { method: 'POST', json: { startUtc: fromInputValue(to.start), endUtc: fromInputValue(to.end), reason: to.reason } });
      const fresh = (await api<Worker[]>('/workers')).find((x) => x.id === w.id);
      if (fresh) set({ timeOff: fresh.timeOff });
      setTo({ start: '', end: '', reason: '' });
      qc.invalidateQueries();
      toast('success', 'Time off added');
    } catch (e) {
      toast('error', errorText(e));
    }
  };

  return (
    <Modal title={w.id ? `Edit ${w.name}` : 'Add worker'} onClose={onClose}>
      <div className="grid-2">
        <div className="field"><label htmlFor="wn">Name</label><input id="wn" value={w.name ?? ''} onChange={(e) => set({ name: e.target.value })} required /></div>
        <div className="field"><label htmlFor="wp">Phone</label><input id="wp" type="tel" value={w.phone ?? ''} onChange={(e) => set({ phone: e.target.value })} /></div>
        <div className="field"><label htmlFor="we">Email</label><input id="we" type="email" value={w.email ?? ''} onChange={(e) => set({ email: e.target.value })} /></div>
        <div className="field"><label htmlFor="wm">Max weekly hours</label><input id="wm" type="number" min={0} max={168} value={w.maxWeeklyHours ?? 40} onChange={(e) => set({ maxWeeklyHours: Number(e.target.value) })} /></div>
        <div className="field"><label htmlFor="wc">Calendar color</label><input id="wc" type="color" value={w.color ?? '#bfdbfe'} onChange={(e) => set({ color: e.target.value })} /></div>
        <div className="field">
          <label htmlFor="wa">Status</label>
          <select id="wa" value={w.active ? 'yes' : 'no'} onChange={(e) => set({ active: e.target.value === 'yes' })}>
            <option value="yes">Active</option><option value="no">Inactive</option>
          </select>
        </div>
      </div>

      <h3>Pay</h3>
      <div className="grid-2">
        <div className="field">
          <label htmlFor="ww">Hourly wage ($)</label>
          <input id="ww" type="number" inputMode="decimal" min={0} step="0.01" value={wage} placeholder="e.g. 18.50" onChange={(e) => setWage(e.target.value)} />
        </div>
        {wageChanged && (
          <div className="field">
            <label htmlFor="wwf">{currentWage ? 'New wage starts' : 'Wage starts'}</label>
            <input id="wwf" type="date" value={wageFrom} onChange={(e) => setWageFrom(e.target.value)} required />
          </div>
        )}
      </div>
      <p className="muted" style={{ marginTop: 0 }}>
        Only admins see wages. Overtime and holiday hours are paid at time and a half. A new wage applies to shifts from its start date
        on; earlier shifts keep the wage they were worked at.
      </p>
      {history.length > 1 || history.some((h) => h.effectiveFrom > todayLocal()) ? (
        <details>
          <summary>Wage history</summary>
          <ul>
            {history.map((h) => (
              <li key={h.id}>
                {formatMoney(h.cents)}/h from {DateTime.fromISO(h.effectiveFrom).toFormat('LLL d, yyyy')}
                {h.effectiveFrom > todayLocal() && <span className="badge warn" style={{ marginLeft: 6 }}>Upcoming</span>}{' '}
                <button className="small secondary" onClick={() => removeWage(h.id)} aria-label={`Remove wage from ${h.effectiveFrom}`}>Remove</button>
              </li>
            ))}
          </ul>
        </details>
      ) : null}

      <h3>Weekly availability</h3>
      <p className="muted">Leave empty for "available any time". An end time earlier than the start runs past midnight (e.g. 20:00–09:00).</p>
      {avail.map((a, i) => (
        <div key={i} className="row" style={{ marginBottom: 6 }}>
          <label className="sr-only" htmlFor={`ad-${i}`}>Day</label>
          <select id={`ad-${i}`} value={a.dayOfWeek} onChange={(e) => set({ availability: avail.map((x, j) => (j === i ? { ...x, dayOfWeek: Number(e.target.value) } : x)) })}>
            {[1, 2, 3, 4, 5, 6, 7].map((d) => <option key={d} value={d}>{WEEKDAY_NAMES[d]}</option>)}
          </select>
          <label className="sr-only" htmlFor={`as-${i}`}>From</label>
          <input id={`as-${i}`} type="time" value={a.startTime} onChange={(e) => set({ availability: avail.map((x, j) => (j === i ? { ...x, startTime: e.target.value } : x)) })} />
          <label className="sr-only" htmlFor={`ae-${i}`}>To</label>
          <input id={`ae-${i}`} type="time" value={a.endTime === '24:00' ? '00:00' : a.endTime} onChange={(e) => set({ availability: avail.map((x, j) => (j === i ? { ...x, endTime: e.target.value } : x)) })} />
          <button className="small secondary" onClick={() => set({ availability: avail.filter((_, j) => j !== i) })} aria-label="Remove window">Remove</button>
        </div>
      ))}
      <button className="small secondary" onClick={() => set({ availability: [...avail, { dayOfWeek: 1, startTime: '08:00', endTime: '16:00' }] })}>Add availability window</button>

      {w.id && (
        <>
          <h3>Time off</h3>
          <ul>
            {(w.timeOff ?? []).map((t) => (
              <li key={t.id}>
                {fmt(t.startUtc)} → {fmt(t.endUtc)} {t.reason}{' '}
                <button className="small secondary" onClick={async () => {
                  await api(`/workers/${w.id}/timeoff/${t.id}`, { method: 'DELETE' });
                  set({ timeOff: (w.timeOff ?? []).filter((x) => x.id !== t.id) });
                  qc.invalidateQueries();
                }}>Remove</button>
              </li>
            ))}
          </ul>
          <div className="grid-2">
            <div className="field"><label htmlFor="ts">From</label><input id="ts" type="datetime-local" value={to.start} onChange={(e) => setTo({ ...to, start: e.target.value })} /></div>
            <div className="field"><label htmlFor="te">To</label><input id="te" type="datetime-local" value={to.end} onChange={(e) => setTo({ ...to, end: e.target.value })} /></div>
            <div className="field"><label htmlFor="tr">Reason</label><input id="tr" value={to.reason} onChange={(e) => setTo({ ...to, reason: e.target.value })} /></div>
          </div>
          <button className="small secondary" disabled={!to.start || !to.end} onClick={addTimeOff}>Add time off</button>
        </>
      )}

      <div className="row" style={{ marginTop: 16 }}>
        <button onClick={save} disabled={busy || !w.name || !wageValid}>Save worker</button>
        <button className="secondary" onClick={onClose}>Cancel</button>
      </div>
    </Modal>
  );
}

/**
 * A worker's sign-in. Without one: invite them by email (they choose their own
 * password from the link). With one: email a password-reset link, or remove the sign-in.
 */
function SignInDialog({ worker, onClose }: { worker: Worker; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useUi();
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const run = async (fn: () => Promise<unknown>, message: string) => {
    setBusy(true);
    try {
      await fn();
      qc.invalidateQueries({ queryKey: ['workers'] });
      setDone(message);
    } catch (e) {
      toast('error', errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const email = worker.user?.email ?? worker.email;

  return (
    <Modal title={`Sign-in: ${worker.name}`} onClose={onClose}>
      {done ? (
        <>
          <p className="issue warning" role="status" style={{ background: 'var(--ok-bg)', color: 'var(--ok)', borderColor: 'var(--ok)' }}>{done}</p>
          <button onClick={onClose}>Done</button>
        </>
      ) : !worker.user ? (
        <>
          {!email ? (
            <p className="issue error">Add an email address for {worker.name} first (Edit). It’s how they sign in.</p>
          ) : (
            <p>
              We’ll email <strong>{email}</strong> an invitation. They open the link, choose their own password, and then see only
              their own shifts.
            </p>
          )}
          <div className="row">
            <button
              disabled={busy || !email}
              onClick={() => run(() => api(`/workers/${worker.id}/invite`, { method: 'POST' }), `Invitation sent to ${email}. The link is valid for 24 hours.`)}
            >
              {busy ? 'Sending…' : 'Send invitation'}
            </button>
            <button className="secondary" onClick={onClose}>Cancel</button>
          </div>
        </>
      ) : (
        <>
          <p><strong>{worker.name}</strong> signs in as <strong>{worker.user.email}</strong>.</p>
          <div className="row">
            <button
              disabled={busy}
              onClick={() => run(() => api(`/workers/${worker.id}/send-password-reset`, { method: 'POST' }), `Password-reset email sent to ${worker.user!.email}.`)}
            >
              Send password reset email
            </button>
            <button
              className="danger"
              disabled={busy}
              onClick={() => run(() => api(`/workers/${worker.id}/sign-in`, { method: 'DELETE' }), `${worker.name} can no longer sign in. They stay on the roster.`)}
            >
              Remove sign-in
            </button>
            <button className="secondary" onClick={onClose}>Cancel</button>
          </div>
          <p className="muted" style={{ fontSize: '0.85rem' }}>
            Removing the sign-in signs them out at once. You can invite them again later.
          </p>
        </>
      )}
    </Modal>
  );
}

/**
 * Permanently delete a worker. Upcoming shifts they were on become OPEN, and the
 * usual GAP warning appears first if that would leave the site unattended.
 */
function DeleteWorkerDialog({ worker, onClose }: { worker: Worker; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useUi();
  const guard = useGapGuard();
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    try {
      const r = await guard((force) =>
        api<{ deleted: boolean; openedShifts: number }>(`/workers/${worker.id}/permanent${force ? '?force=true' : ''}`, {
          method: 'DELETE',
        }),
      );
      if (r === null) {
        setBusy(false);
        return; // cancelled at the GAP warning
      }
      toast(
        r.openedShifts ? 'warning' : 'success',
        r.openedShifts
          ? `Deleted ${worker.name}. ${r.openedShifts} upcoming shift(s) are now OPEN and need someone.`
          : `Deleted ${worker.name}`,
      );
      qc.invalidateQueries();
      onClose();
    } catch (e) {
      toast('error', errorText(e));
      setBusy(false);
    }
  };
  return (
    <Modal title={`Delete ${worker.name}?`} onClose={onClose}>
      <p>This permanently removes:</p>
      <ul>
        <li>{worker.name}'s worker record, availability and time off</li>
        <li>{worker.user ? `their sign-in (${worker.user.email}), which stops working immediately` : 'their sign-in, if they have one'}</li>
        <li>every shift they were on, <strong>past and future</strong>, so their hours disappear from reports</li>
      </ul>
      <p>
        Upcoming shifts they were on become <strong>OPEN</strong>. If that would leave the site unattended, you'll see the
        exact GAP first. This can't be undone.
      </p>
      <p className="muted">
        Someone leaving whose hours you want to keep? Use <strong>Edit → Status: Inactive</strong> instead.
      </p>
      <div className="row">
        <button className="danger" onClick={go} disabled={busy}>{busy ? 'Deleting…' : 'Delete permanently'}</button>
        <button className="secondary" onClick={onClose} autoFocus>Cancel</button>
      </div>
    </Modal>
  );
}
