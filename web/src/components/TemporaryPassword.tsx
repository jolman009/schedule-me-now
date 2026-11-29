import { useState } from 'react';
import { useUi } from './ui';

/** Shows a one-time temporary password with a copy button. Used for workers and admins. */
export function TemporaryPasswordResult({
  name,
  email,
  password,
  onDone,
}: {
  name: string;
  email: string;
  password: string;
  onDone: () => void;
}) {
  const { toast } = useUi();
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(password);
      setCopied(true);
    } catch {
      toast('warning', 'Copy failed — select the password and copy it by hand');
    }
  };
  return (
    <>
      <p>
        Give {name} these details in person or by phone or text. <strong>This password is shown only once</strong>, and
        isn't stored anywhere you can see it again. They'll choose their own password when they first sign in.
      </p>
      <div className="card" style={{ margin: '12px 0' }}>
        <div className="muted">Sign-in email</div>
        <div style={{ fontWeight: 700 }}>{email}</div>
        <div className="muted" style={{ marginTop: 8 }}>Temporary password</div>
        <div
          className="temp-password"
          style={{ fontFamily: 'ui-monospace, Menlo, Consolas, monospace', fontSize: '1.4rem', fontWeight: 700, letterSpacing: '0.05em', userSelect: 'all' }}
        >
          {password}
        </div>
      </div>
      <div className="row">
        <button onClick={copy}>{copied ? 'Copied ✓' : 'Copy password'}</button>
        <button className="secondary" onClick={onDone}>Done</button>
      </div>
    </>
  );
}
