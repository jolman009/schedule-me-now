import { FormEvent, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ApiError, api } from '../api';
import { useAuth } from '../auth';
import type { User } from '../types';
import { useUi } from '../components/ui';

const MIN = 10;

/**
 * Change your own password. Shown on its own (no navigation) when the account
 * must choose a new password: first sign-in with a demo or temporary password.
 */
export function ChangePasswordPage({ forced = false }: { forced?: boolean }) {
  const { user, setSession, logout } = useAuth();
  const { toast } = useUi();
  const navigate = useNavigate();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ field?: string; text: string } | null>(null);

  const tooShort = next.length > 0 && next.length < MIN;
  const mismatch = confirm.length > 0 && confirm !== next;
  const canSubmit = current && next.length >= MIN && next === confirm && !busy;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ token: string; user: User }>('/auth/change-password', {
        method: 'POST',
        json: { currentPassword: current, newPassword: next },
      });
      setSession(r.token, r.user);
      toast('success', 'Password changed');
      navigate('/', { replace: true });
    } catch (err) {
      const field = err instanceof ApiError ? (err.body as { field?: string }).field : undefined;
      setError({ field, text: err instanceof Error ? err.message : 'Something went wrong' });
    } finally {
      setBusy(false);
    }
  };

  const type = show ? 'text' : 'password';
  return (
    <div className="login card">
      <h1>{forced ? 'Choose your own password' : 'Change password'}</h1>
      {forced && (
        <p>
          You signed in with a shared or temporary password. Choose a new one that only you know before continuing.
        </p>
      )}
      <form onSubmit={submit} noValidate>
        <input type="email" autoComplete="username" value={user?.email ?? ''} readOnly hidden />
        <div className="field">
          <label htmlFor="cp-current">{forced ? 'Current (temporary) password' : 'Current password'}</label>
          <input
            id="cp-current"
            type={type}
            autoComplete="current-password"
            value={current}
            onChange={(e) => setCurrent(e.target.value)}
            aria-invalid={error?.field === 'currentPassword'}
            style={{ width: '100%' }}
            required
          />
        </div>
        <div className="field">
          <label htmlFor="cp-new">New password</label>
          <input
            id="cp-new"
            type={type}
            autoComplete="new-password"
            value={next}
            onChange={(e) => setNext(e.target.value)}
            aria-invalid={tooShort || error?.field === 'newPassword'}
            aria-describedby="cp-rules"
            style={{ width: '100%' }}
            required
          />
          <p id="cp-rules" className={tooShort ? 'issue warning' : 'muted'} style={{ fontSize: '0.9rem', margin: '4px 0 0' }}>
            At least {MIN} characters ({next.length}/{MIN}). A few unrelated words, like "blue kettle on the stove", is
            strong and easy to remember.
          </p>
        </div>
        <div className="field">
          <label htmlFor="cp-confirm">Type the new password again</label>
          <input
            id="cp-confirm"
            type={type}
            autoComplete="new-password"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            aria-invalid={mismatch}
            aria-describedby={mismatch ? 'cp-mismatch' : undefined}
            style={{ width: '100%' }}
            required
          />
          {mismatch && (
            <p id="cp-mismatch" className="issue warning" style={{ margin: '4px 0 0' }}>
              The two new passwords don’t match yet.
            </p>
          )}
        </div>
        <label style={{ fontWeight: 400 }}>
          <input type="checkbox" checked={show} onChange={(e) => setShow(e.target.checked)} style={{ minHeight: 0, marginRight: 6 }} />
          Show passwords
        </label>
        {error && (
          <p className="issue error" role="alert">
            {error.text}
          </p>
        )}
        <div className="row" style={{ marginTop: 12 }}>
          <button type="submit" disabled={!canSubmit}>
            {busy ? 'Saving…' : 'Save new password'}
          </button>
          {forced ? (
            <button type="button" className="secondary" onClick={logout}>
              Sign out
            </button>
          ) : (
            <button type="button" className="secondary" onClick={() => navigate(-1)}>
              Cancel
            </button>
          )}
        </div>
      </form>
    </div>
  );
}
