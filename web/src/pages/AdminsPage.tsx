import { FormEvent, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../auth';
import { api, downloadFile } from '../api';
import { fmt } from '../time';
import { Modal, errorText, useUi } from '../components/ui';

interface Admin {
  id: string;
  name: string;
  email: string;
  isOwner: boolean;
  /** false = an account from before email sign-in that its owner hasn't claimed yet */
  hasSignIn: boolean;
  createdAt: string;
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
        <button onClick={() => setCreating(true)}>Invite an admin</button>
      </div>
      <p className="muted">
        Admins can edit the schedule, workers, templates and rules, and manage other admins. Workers sign in from the
        Workers page and only see their own shifts.
      </p>

      {demo && me && (
        <div className="issue warning" role="status" style={{ marginBottom: 12 }}>
          {me.email === DEMO_EMAIL ? (
            <>
              You're signed in as the shared demo account. Invite yourself as an admin, accept the invitation from your email, then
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
            <tr><th>Name</th><th>Email (sign-in)</th><th>Sign-in</th><th>Created</th><th><span className="sr-only">Actions</span></th></tr>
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
                  {a.hasSignIn ? (
                    <span className="badge ok">Email sign-in</span>
                  ) : (
                    <span className="badge warn" title="Signs in by creating an account or using Forgot password with this email">Not claimed yet</span>
                  )}
                </td>
                <td>{fmt(a.createdAt, 'LLL d, yyyy')}</td>
                <td>
                  {a.isYou ? (
                    <span className="muted">Use "Change password" in the header</span>
                  ) : (
                    <div className="row">
                      <button className="small secondary" onClick={() => setResetting(a)}>Reset password</button>
                      {a.isOwner ? (
                        <span className="muted">Owner (can’t be removed)</span>
                      ) : (
                        <button className="small danger" onClick={() => setRemoving(a)}>Remove</button>
                      )}
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <DownloadAllData />
      <StartFresh />
      {me?.isOwner && <DeleteBusiness />}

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
  const [sentTo, setSentTo] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const r = await api<{ email: string }>('/admin/users', { method: 'POST', json: { name, email } });
      setSentTo(r.email);
      qc.invalidateQueries({ queryKey: ['admins'] });
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="Invite an admin" onClose={onClose}>
      {sentTo ? (
        <>
          <p>
            Invitation sent to <strong>{sentTo}</strong>. They open the link, choose their own password, and get full admin
            access to this business. The link is valid for 24 hours.
          </p>
          <button onClick={onClose}>Done</button>
        </>
      ) : (
        <form onSubmit={submit}>
          <p>Admins can edit the schedule, workers, templates and settings, and manage other admins.</p>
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
              {busy ? 'Sending…' : 'Send invitation'}
            </button>
            <button type="button" className="secondary" onClick={onClose}>Cancel</button>
          </div>
        </form>
      )}
    </Modal>
  );
}

function ResetAdminDialog({ admin, onClose }: { admin: Admin; onClose: () => void }) {
  const { toast } = useUi();
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const go = async () => {
    setBusy(true);
    try {
      await api(`/admin/users/${admin.id}/send-password-reset`, { method: 'POST' });
      setSent(true);
    } catch (e) {
      toast('error', errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={`Reset password: ${admin.name}`} onClose={onClose}>
      {sent ? (
        <>
          <p>A password-reset link was emailed to <strong>{admin.email}</strong>.</p>
          <button onClick={onClose}>Done</button>
        </>
      ) : (
        <>
          <p>We’ll email {admin.name} a link to choose a new password. Their current password keeps working until they do.</p>
          <div className="row">
            <button onClick={go} disabled={busy}>{busy ? 'Sending…' : 'Send reset email'}</button>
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

/** Download everything the business has in one zip file (its backup). */
function useDownloadAll() {
  const { toast } = useUi();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const run = async () => {
    setBusy(true);
    try {
      await downloadFile('/admin/export', {});
      setDone(true);
      toast('success', 'Downloaded. Keep the file somewhere safe: it holds personal details.');
      qc.invalidateQueries({ queryKey: ['audit'] });
    } catch (e) {
      toast('error', errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return { run, busy, done };
}

function DownloadAllData() {
  const { run, busy } = useDownloadAll();
  return (
    <section className="card" style={{ marginTop: 24 }} aria-labelledby="download-all-h">
      <h2 id="download-all-h" style={{ marginTop: 0 }}>Download all data</h2>
      <p>
        One zip file with everything this business has: workers, shifts, time off, clock punches, shift requests,
        settings and the activity log. It has a complete copy (<code>export.json</code>) plus spreadsheet files for
        the main lists.
      </p>
      <p className="muted">
        This is your backup: the database plan in use doesn’t keep copies we can restore. Download it regularly
        and keep it somewhere safe, since it holds names, phone numbers, emails and pay rates.
      </p>
      <button onClick={run} disabled={busy}>{busy ? 'Preparing…' : 'Download all data'}</button>
    </section>
  );
}

/** Remove all workers and schedules (e.g. the demo data) so the site starts empty. */
function StartFresh() {
  const qc = useQueryClient();
  const { toast } = useUi();
  const summary = useQuery({ queryKey: ['data-summary'], queryFn: () => api<DataSummary>('/admin/data-summary') });
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const backup = useDownloadAll();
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
              <p className={backup.done ? undefined : 'issue warning'} role="status">
                {backup.done ? (
                  <>Copy downloaded. </>
                ) : (
                  <>
                    <strong>Download a copy first?</strong> Once removed, these records can’t be brought back.{' '}
                  </>
                )}
                <button className="secondary" onClick={backup.run} disabled={backup.busy}>
                  {backup.busy ? 'Preparing…' : backup.done ? 'Download again' : 'Download all data'}
                </button>
              </p>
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

interface DeletionSummary {
  businessName: string;
  admins: number;
  workers: number;
  shifts: number;
  timePunches: number;
  timeOff: number;
}

/** Matches the server: case and extra spaces don't matter. */
const sameName = (a: string, b: string) => {
  const norm = (v: string) => v.trim().replace(/\s+/g, ' ').toLowerCase();
  return norm(a) !== '' && norm(a) === norm(b);
};

/** Owner only: delete the whole business, its data and every sign-in, for good. */
function DeleteBusiness() {
  const { toast } = useUi();
  const { signOut } = useAuth();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const backup = useDownloadAll();
  const summary = useQuery({
    queryKey: ['business-deletion'],
    queryFn: () => api<DeletionSummary>('/admin/business-deletion'),
    enabled: open,
  });
  const d = summary.data;

  const close = () => {
    setOpen(false);
    setTyped('');
  };

  const go = async () => {
    if (!d) return;
    setBusy(true);
    try {
      await api('/admin/delete-business', { method: 'POST', json: { confirm: typed } });
    } catch (e) {
      toast('error', errorText(e));
      setBusy(false);
      return;
    }
    await signOut(`${d.businessName} and all its data were deleted. Everyone who had a sign-in for it has been signed out.`);
    navigate('/signin', { replace: true });
  };

  return (
    <section className="card" style={{ marginTop: 24, borderColor: 'var(--danger)' }} aria-labelledby="delete-business-h">
      <h2 id="delete-business-h" style={{ marginTop: 0 }}>Delete this business</h2>
      <p>
        Close your account for good: removes the business, all of its data and every admin and worker sign-in. Only
        you, the owner, can do this.
      </p>
      {!open ? (
        <button className="danger" onClick={() => setOpen(true)}>Delete this business…</button>
      ) : (
        <Modal title="Delete this business?" onClose={busy ? () => {} : close}>
          {summary.error && <p className="issue error">{errorText(summary.error)}</p>}
          {!d ? (
            !summary.error && <p role="status">Loading…</p>
          ) : (
            <>
              <p>
                This deletes <strong>{d.businessName}</strong> right away. Nothing can be brought back afterwards.
              </p>
              <ul style={{ margin: '4px 0 12px' }}>
                <li>{n(d.admins, 'admin sign-in', 'admin sign-ins')} (yours too) and {n(d.workers, 'worker', 'workers')} with their sign-ins</li>
                <li>{n(d.shifts, 'shift', 'shifts')}, {n(d.timePunches, 'clock punch', 'clock punches')} and {n(d.timeOff, 'time-off entry', 'time-off entries')}</li>
                <li>templates, settings, shift requests, notifications and the activity log</li>
              </ul>
              <p className={backup.done ? undefined : 'issue warning'} role="status">
                {backup.done ? <>Copy downloaded. </> : <><strong>Download a copy first?</strong> You may need it for payroll or records.{' '}</>}
                <button className="secondary" onClick={backup.run} disabled={backup.busy || busy}>
                  {backup.busy ? 'Preparing…' : backup.done ? 'Download again' : 'Download all data'}
                </button>
              </p>
              <label htmlFor="db-confirm">
                Type the business name, <strong>{d.businessName}</strong>, to confirm.
              </label>
              <input
                id="db-confirm"
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
                autoComplete="off"
                spellCheck={false}
                style={{ width: '100%' }}
              />
              <div className="row" style={{ marginTop: 12, justifyContent: 'flex-end' }}>
                <button className="secondary" onClick={close} disabled={busy}>Cancel</button>
                <button className="danger" disabled={busy || !sameName(typed, d.businessName)} onClick={go}>
                  {busy ? 'Deleting…' : 'Delete business for good'}
                </button>
              </div>
            </>
          )}
        </Modal>
      )}
    </section>
  );
}
