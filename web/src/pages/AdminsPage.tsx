import { FormEvent, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import { fmt } from '../time';
import { Modal, errorText, useUi } from '../components/ui';
import { TemporaryPasswordResult } from '../components/TemporaryPassword';

interface Admin {
  id: string;
  name: string;
  email: string;
  mustChangePassword: boolean;
  createdAt: string;
  passwordChangedAt: string | null;
  isYou: boolean;
}

const DEMO_EMAIL = 'supervisor@example.com';

/** Admin (supervisor) accounts: people who can edit the schedule, workers and settings. */
export function AdminsPage() {
  const admins = useQuery({ queryKey: ['admins'], queryFn: () => api<Admin[]>('/admin/users') });
  const [creating, setCreating] = useState(false);
  const [resetting, setResetting] = useState<Admin | null>(null);
  const [removing, setRemoving] = useState<Admin | null>(null);
  const list = admins.data ?? [];
  const me = list.find((a) => a.isYou);
  const demo = list.find((a) => a.email === DEMO_EMAIL);

  return (
    <>
      <div className="toolbar">
        <h1 style={{ margin: 0, marginRight: 'auto' }}>Admins</h1>
        <button onClick={() => setCreating(true)}>Create admin account</button>
      </div>
      <p className="muted">
        Admins can edit the schedule, workers, templates and rules, and manage other admins. Workers sign in from the
        Workers page and only see their own shifts.
      </p>

      {demo && me && (
        <div className="issue warning" role="status" style={{ marginBottom: 12 }}>
          {me.email === DEMO_EMAIL ? (
            <>
              You're signed in as the shared demo account. Create an admin account for yourself, sign in with it, then
              remove <strong>{DEMO_EMAIL}</strong> here.
            </>
          ) : (
            <>
              The demo account <strong>{DEMO_EMAIL}</strong> still exists. Once your own account works, remove it so
              nobody can use it.
            </>
          )}
        </div>
      )}

      {admins.error && <p className="issue error">{errorText(admins.error)}</p>}
      <div className="table-wrap">
        <table>
          <thead>
            <tr><th>Name</th><th>Email (sign-in)</th><th>Password</th><th>Created</th><th><span className="sr-only">Actions</span></th></tr>
          </thead>
          <tbody>
            {list.map((a) => (
              <tr key={a.id}>
                <td>
                  {a.name} {a.isYou && <span className="badge ok">You</span>}{' '}
                  {a.email === DEMO_EMAIL && <span className="badge warn">Demo</span>}
                </td>
                <td>{a.email}</td>
                <td>
                  {a.mustChangePassword ? (
                    <span className="badge warn">Must set password</span>
                  ) : (
                    <span className="badge ok">Has own password</span>
                  )}
                </td>
                <td>{fmt(a.createdAt, 'LLL d, yyyy')}</td>
                <td>
                  {a.isYou ? (
                    <span className="muted">Use "Change password" in the header</span>
                  ) : (
                    <div className="row">
                      <button className="small secondary" onClick={() => setResetting(a)}>Reset password</button>
                      <button className="small danger" onClick={() => setRemoving(a)}>Remove</button>
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <StartFresh />

      {creating && <CreateAdminDialog onClose={() => setCreating(false)} />}
      {resetting && <ResetAdminDialog admin={resetting} onClose={() => setResetting(null)} />}
      {removing && <RemoveAdminDialog admin={removing} onClose={() => setRemoving(null)} />}
    </>
  );
}

function CreateAdminDialog({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<{ email: string; temporaryPassword: string } | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const r = await api<{ email: string; temporaryPassword: string }>('/admin/users', { method: 'POST', json: { name, email } });
      setResult(r);
      qc.invalidateQueries({ queryKey: ['admins'] });
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="Create admin account" onClose={onClose}>
      {result ? (
        <TemporaryPasswordResult name={name} email={result.email} password={result.temporaryPassword} onDone={onClose} />
      ) : (
        <form onSubmit={submit}>
          <p>The new admin gets a temporary password and must choose their own at first sign-in.</p>
          <div className="field">
            <label htmlFor="na-name">Name</label>
            <input id="na-name" value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" style={{ width: '100%' }} required />
          </div>
          <div className="field">
            <label htmlFor="na-email">Email (used to sign in)</label>
            <input id="na-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="off" style={{ width: '100%' }} required />
          </div>
          {error && <p className="issue error" role="alert">{error}</p>}
          <div className="row">
            <button type="submit" disabled={busy || !name.trim() || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim())}>
              {busy ? 'Creating…' : 'Create admin'}
            </button>
            <button type="button" className="secondary" onClick={onClose}>Cancel</button>
          </div>
        </form>
      )}
    </Modal>
  );
}

function ResetAdminDialog({ admin, onClose }: { admin: Admin; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useUi();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ email: string; temporaryPassword: string } | null>(null);
  const go = async () => {
    setBusy(true);
    try {
      setResult(await api(`/admin/users/${admin.id}/temporary-password`, { method: 'POST' }));
      qc.invalidateQueries({ queryKey: ['admins'] });
    } catch (e) {
      toast('error', errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={`Reset password: ${admin.name}`} onClose={onClose}>
      {result ? (
        <TemporaryPasswordResult name={admin.name} email={result.email} password={result.temporaryPassword} onDone={onClose} />
      ) : (
        <>
          <p>
            {admin.name}'s current password stops working immediately and they're signed out everywhere. They'll sign in
            with a temporary password and choose a new one.
          </p>
          <div className="row">
            <button onClick={go} disabled={busy}>{busy ? 'Working…' : 'Reset password'}</button>
            <button className="secondary" onClick={onClose}>Cancel</button>
          </div>
        </>
      )}
    </Modal>
  );
}

function RemoveAdminDialog({ admin, onClose }: { admin: Admin; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useUi();
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    try {
      await api(`/admin/users/${admin.id}`, { method: 'DELETE' });
      toast('success', `Removed ${admin.email}`);
      qc.invalidateQueries({ queryKey: ['admins'] });
      onClose();
    } catch (e) {
      toast('error', errorText(e));
      setBusy(false);
    }
  };
  return (
    <Modal title={`Remove ${admin.name}?`} onClose={onClose}>
      <p>
        <strong>{admin.email}</strong> will be signed out immediately and won't be able to sign in again. Their past
        changes stay in the audit log. This can't be undone, but you can always create a new admin account.
      </p>
      <div className="row">
        <button className="danger" onClick={go} disabled={busy}>{busy ? 'Removing…' : 'Remove admin'}</button>
        <button className="secondary" onClick={onClose} autoFocus>Cancel</button>
      </div>
    </Modal>
  );
}

interface DataSummary {
  workers: number;
  workerLogins: number;
  shifts: number;
  assignments: number;
  timeOff: number;
  notifications: number;
  demoAdminWillBeRemoved: boolean;
  demoDataPresent: boolean;
}

const CONFIRM_PHRASE = 'DELETE ALL DATA';
const n = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** Remove all workers and schedules (e.g. the demo data) so the site starts empty. */
function StartFresh() {
  const qc = useQueryClient();
  const { toast } = useUi();
  const summary = useQuery({ queryKey: ['data-summary'], queryFn: () => api<DataSummary>('/admin/data-summary') });
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const d = summary.data;
  if (!d) return null;
  const empty = d.workers === 0 && d.shifts === 0 && !d.demoAdminWillBeRemoved;

  const go = async () => {
    setBusy(true);
    try {
      await api('/admin/reset-data', { method: 'POST', json: { confirm: typed.trim() } });
      toast('success', 'Done: the site is empty and ready for your real workers and schedule');
      setOpen(false);
      setTyped('');
      qc.invalidateQueries();
    } catch (e) {
      toast('error', errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card" style={{ marginTop: 24, borderColor: d.demoDataPresent ? 'var(--warn)' : undefined }} aria-labelledby="start-fresh-h">
      <h2 id="start-fresh-h" style={{ marginTop: 0 }}>Start fresh</h2>
      {empty ? (
        <p>The site has no workers or shifts yet. Add workers on the Workers page, then generate a week on the Schedule page.</p>
      ) : (
        <>
          <p>
            {d.demoDataPresent
              ? 'The site still has the example (demo) data. '
              : ''}
            Remove every worker and schedule so you can enter your real ones. All admins share the same data, so this
            clears it for everyone.
          </p>
          <div className="grid-2" style={{ marginBottom: 12 }}>
            <div>
              <strong>Removed</strong>
              <ul style={{ margin: '4px 0' }}>
                <li>{n(d.workers, 'worker', 'workers')} and {n(d.workerLogins, 'worker sign-in', 'worker sign-ins')}</li>
                <li>{n(d.shifts, 'shift', 'shifts')} and {n(d.assignments, 'shift assignment', 'shift assignments')}</li>
                <li>{n(d.timeOff, 'time-off entry', 'time-off entries')} and {n(d.notifications, 'notification', 'notifications')}</li>
                {d.demoAdminWillBeRemoved && <li>the demo admin account supervisor@example.com</li>}
              </ul>
            </div>
            <div>
              <strong>Kept</strong>
              <ul style={{ margin: '4px 0' }}>
                <li>your admin account and the other admin accounts</li>
                <li>shift templates and validation rules</li>
                <li>the audit log (the reset is recorded there)</li>
              </ul>
            </div>
          </div>
          {!open ? (
            <button className="danger" onClick={() => setOpen(true)}>Start fresh…</button>
          ) : (
            <div>
              <label htmlFor="sf-confirm">
                This can't be undone. Type <code>{CONFIRM_PHRASE}</code> to confirm.
              </label>
              <div className="row">
                <input
                  id="sf-confirm"
                  value={typed}
                  onChange={(e) => setTyped(e.target.value)}
                  autoComplete="off"
                  spellCheck={false}
                  style={{ minWidth: 220 }}
                />
                <button className="danger" disabled={busy || typed.trim() !== CONFIRM_PHRASE} onClick={go}>
                  {busy ? 'Removing…' : 'Remove all workers and schedules'}
                </button>
                <button className="secondary" onClick={() => { setOpen(false); setTyped(''); }}>Cancel</button>
              </div>
            </div>
          )}
        </>
      )}
    </section>
  );
}
