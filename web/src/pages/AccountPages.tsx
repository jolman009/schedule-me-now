import { FormEvent, ReactNode, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, ApiError } from '../api';
import { useAuth } from '../auth';
import { appOrigin, getSupabase, publicSettings } from '../supabase';
import { GoogleButton } from '../components/GoogleButton';
import { WeekStartSelect } from '../components/WeekStartSelect';
import { BrandLockup } from '../components/Brand';
import { LegalFooter } from './LegalPages';
import type { User } from '../types';

export const MIN_PASSWORD = 10;

/** Stratos Workforce, the separate site where workers sign in to see shifts, clock in and send requests. */
const WORKER_SITE_URL = 'https://stratos-workforce.vercel.app/';

// ---------- shared bits ----------
function AuthCard({ title, children, wide = false }: { title: string; children: ReactNode; wide?: boolean }) {
  return (
    <div className={`login card ${wide ? 'wide' : ''}`}>
      <p className="brand-small">
        <Link to="/" aria-label="Schedule Me Now home"><BrandLockup size={40} /></Link>
      </p>
      <h1>{title}</h1>
      {children}
      <p className="legal-links muted">
        <Link to="/terms">Terms</Link> · <Link to="/privacy">Privacy</Link>
      </p>
    </div>
  );
}

function Field(props: {
  id: string;
  label: string;
  type?: string;
  value: string;
  onChange: (v: string) => void;
  autoComplete?: string;
  hint?: ReactNode;
  invalid?: boolean;
}) {
  return (
    <div className="field">
      <label htmlFor={props.id}>{props.label}</label>
      <input
        id={props.id}
        type={props.type ?? 'text'}
        value={props.value}
        onChange={(e) => props.onChange(e.target.value)}
        autoComplete={props.autoComplete}
        aria-invalid={props.invalid || undefined}
        aria-describedby={props.hint ? `${props.id}-hint` : undefined}
        style={{ width: '100%' }}
        required
      />
      {props.hint && (
        <p id={`${props.id}-hint`} className="muted" style={{ fontSize: '0.9rem', margin: '4px 0 0' }}>
          {props.hint}
        </p>
      )}
    </div>
  );
}

/** Turn Supabase's messages into plain language. */
function friendly(message: string) {
  if (/invalid login credentials/i.test(message)) return 'Wrong email or password.';
  if (/email not confirmed/i.test(message)) return 'Please confirm your email first. Check your inbox for the link we sent.';
  if (/rate limit/i.test(message)) return 'Too many emails were sent recently. Please wait a few minutes and try again.';
  if (/already registered/i.test(message)) return 'That email already has an account. Try signing in, or use "Forgot password?".';
  if (/password should be|weak password/i.test(message)) return `Choose a longer password (at least ${MIN_PASSWORD} characters, not a common one).`;
  return message;
}

function useSignedOutReason() {
  return useState(() => {
    try {
      const r = sessionStorage.getItem('signed-out-reason');
      sessionStorage.removeItem('signed-out-reason');
      return r;
    } catch {
      return null;
    }
  })[0];
}

// ---------- landing ----------
export function LandingPage() {
  const features = [
    ['🚨', 'No unattended gaps', 'A live 24/7 timeline flags any minute with nobody on site, with exact start and end times, and warns before a change would create one.'],
    ['🌙', 'Overnight shifts done right', 'Shifts that cross midnight show on both days, and daylight-saving nights are counted in real hours.'],
    ['⏰', 'Early starts and handoffs', 'Someone arriving early is shown as planned overlap, not a conflict, and flagged for pay and overtime review.'],
    ['📋', 'Smart assigning', 'Pick from available staff only. Double-booking, rest time, overtime and too many nights in a row are checked for you.'],
    ['📞', 'Call-outs in one tap', 'Record a call-out and get replacements ranked by availability, hours worked and rest.'],
    ['📤', 'Share and export', 'Your team sees their own shifts on their phone. Export to PDF, CSV or their calendar.'],
  ];
  return (
    <div className="landing">
      <header className="landing-header">
        <span className="brand"><BrandLockup size={36} /></span>
        <nav aria-label="Account" className="row">
          <Link className="btn secondary on-dark" to="/signin">Sign in</Link>
          <Link className="btn on-dark-solid" to="/signup">Create account</Link>
        </nav>
      </header>
      <main id="main">
        <section className="hero">
          <img className="hero-mark" src="/brand/mark.png" alt="" width={256} height={256} />
          <h1>Staff every shift, with no gaps.</h1>
          <p className="lede">
            Shift scheduling for small businesses that can’t leave the doors unattended: build the week, see coverage at a
            glance, and handle call-outs in minutes.
          </p>
          <div className="row hero-cta">
            <Link className="btn big" to="/signup">Create your free account</Link>
            <Link className="btn secondary big" to="/signin">Sign in</Link>
          </div>
          <p className="hero-worker">
            Here to see your shifts or clock in? <a href={WORKER_SITE_URL} style={{ whiteSpace: 'nowrap' }}>Worker sign in</a>
          </p>
        </section>

        <section aria-labelledby="features-h" className="features">
          <h2 id="features-h" className="sr-only">What it does</h2>
          {features.map(([icon, title, text]) => (
            <article key={title} className="feature card">
              <h3>
                <span aria-hidden="true">{icon}</span> {title}
              </h3>
              <p>{text}</p>
            </article>
          ))}
        </section>

        <section aria-labelledby="how-h" className="how">
          <h2 id="how-h">Up and running in three steps</h2>
          <ol>
            <li><strong>Create your account</strong> and confirm your email.</li>
            <li><strong>Name your business</strong> and pick its time zone. You start with a ready-made 24/7 shift pattern.</li>
            <li><strong>Add your team</strong>, generate the week, and assign shifts. Invite staff by email to see their own schedule.</li>
          </ol>
          <Link className="btn big" to="/signup">Get started</Link>
        </section>
      </main>
      <LegalFooter />
    </div>
  );
}

// ---------- sign in ----------
export function SignInPage() {
  const navigate = useNavigate();
  const reason = useSignedOutReason();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [resent, setResent] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    setUnconfirmed(false);
    try {
      const sb = await getSupabase();
      const { error: err } = await sb.auth.signInWithPassword({ email: email.trim(), password });
      if (err) {
        setUnconfirmed(/email not confirmed/i.test(err.message));
        setError(friendly(err.message));
        return;
      }
      navigate('/', { replace: true });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const resend = async () => {
    const sb = await getSupabase();
    const { error: err } = await sb.auth.resend({ type: 'signup', email: email.trim(), options: { emailRedirectTo: `${appOrigin()}/` } });
    if (err) setError(friendly(err.message));
    else setResent(true);
  };

  return (
    <AuthCard title="Sign in">
      {reason && <p className="issue warning" role="status">{reason}</p>}
      <GoogleButton from="signin" />
      <form onSubmit={submit}>
        <Field id="si-email" label="Email" type="email" autoComplete="username" value={email} onChange={setEmail} />
        <Field id="si-password" label="Password" type="password" autoComplete="current-password" value={password} onChange={setPassword} />
        {error && <p className="issue error" role="alert">{error}</p>}
        {unconfirmed && (
          <p>
            {resent ? 'Sent. Check your inbox (and spam folder).' : <button type="button" className="secondary small" onClick={resend}>Resend the confirmation email</button>}
          </p>
        )}
        <button type="submit" disabled={busy || !email || !password} style={{ width: '100%', justifyContent: 'center' }}>
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
      </form>
      <p className="row spread" style={{ marginTop: 12 }}>
        <Link to="/forgot-password">Forgot password?</Link>
        <Link to="/signup">Create an account</Link>
      </p>
      <p className="muted" style={{ marginBottom: 0 }}>
        Here to see your shifts or clock in? <a href={WORKER_SITE_URL} style={{ whiteSpace: 'nowrap' }}>Worker sign in</a>
      </p>
    </AuthCard>
  );
}

// ---------- sign up ----------
export function SignUpPage() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [sentTo, setSentTo] = useState<string | null>(null);
  const navigate = useNavigate();

  const tooShort = password.length > 0 && password.length < MIN_PASSWORD;
  const mismatch = confirm.length > 0 && confirm !== password;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (password.length < MIN_PASSWORD || password !== confirm) return;
    setBusy(true);
    setError('');
    try {
      const sb = await getSupabase();
      const { data, error: err } = await sb.auth.signUp({
        email: email.trim(),
        password,
        options: { emailRedirectTo: `${appOrigin()}/` },
      });
      if (err) return setError(friendly(err.message));
      // With email confirmation on (the default), there's no session until they click the link.
      if (data.session) navigate('/', { replace: true });
      else setSentTo(email.trim());
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (sentTo) {
    return (
      <AuthCard title="Check your email">
        <p>
          We sent a confirmation link to <strong>{sentTo}</strong>. Open it on this device to finish creating your account,
          then you’ll set up your business.
        </p>
        <p className="muted">Nothing there after a few minutes? Check your spam folder, or sign in to resend it.</p>
        <Link className="btn secondary" to="/signin">Back to sign in</Link>
      </AuthCard>
    );
  }

  return (
    <AuthCard title="Create your account">
      <GoogleButton from="signin" />
      <form onSubmit={submit} noValidate>
        <Field id="su-email" label="Work email" type="email" autoComplete="username" value={email} onChange={setEmail} />
        <Field
          id="su-password"
          label="Password"
          type="password"
          autoComplete="new-password"
          value={password}
          onChange={setPassword}
          invalid={tooShort}
          hint={`At least ${MIN_PASSWORD} characters. A few unrelated words, like "blue kettle on the stove", is strong and easy to remember.`}
        />
        <Field id="su-confirm" label="Type the password again" type="password" autoComplete="new-password" value={confirm} onChange={setConfirm} invalid={mismatch} />
        {mismatch && <p className="issue warning">The two passwords don’t match yet.</p>}
        {error && <p className="issue error" role="alert">{error}</p>}
        <button
          type="submit"
          disabled={busy || !email || password.length < MIN_PASSWORD || password !== confirm}
          style={{ width: '100%', justifyContent: 'center' }}
        >
          {busy ? 'Creating…' : 'Create account'}
        </button>
        <p className="muted" style={{ fontSize: '0.85rem', marginBottom: 0 }}>
          By creating an account, you agree to the <Link to="/terms">Terms of service</Link> and the{' '}
          <Link to="/privacy">Privacy notice</Link>.
        </p>
      </form>
      <p style={{ marginTop: 12 }}>
        Already have an account? <Link to="/signin">Sign in</Link>
      </p>
      <p className="muted" style={{ fontSize: '0.85rem' }}>
        Joining an existing business? Ask its admin to invite you instead. The invitation email lets you set your password.
      </p>
    </AuthCard>
  );
}

// ---------- forgot password ----------
export function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState('');
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const sb = await getSupabase();
      const { error: err } = await sb.auth.resetPasswordForEmail(email.trim(), { redirectTo: `${appOrigin()}/reset-password` });
      if (err) setError(friendly(err.message));
      else setSent(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <AuthCard title="Reset your password">
      {sent ? (
        <>
          <p>If <strong>{email.trim()}</strong> has an account, a reset link is on its way. Open it on this device.</p>
          <Link className="btn secondary" to="/signin">Back to sign in</Link>
        </>
      ) : (
        <form onSubmit={submit}>
          <Field id="fp-email" label="Email" type="email" autoComplete="username" value={email} onChange={setEmail} />
          {error && <p className="issue error" role="alert">{error}</p>}
          <button type="submit" disabled={busy || !email} style={{ width: '100%', justifyContent: 'center' }}>
            {busy ? 'Sending…' : 'Email me a reset link'}
          </button>
          <p style={{ marginTop: 12 }}>
            <Link to="/signin">Back to sign in</Link>
          </p>
        </form>
      )}
    </AuthCard>
  );
}

// ---------- choose a password (reset link, invitation link, or "Change password") ----------
export function SetPasswordPage({ mode }: { mode: 'reset' | 'invite' | 'change' }) {
  const { clearRecovery, refreshMe, email } = useAuth();
  const navigate = useNavigate();
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);
  const titles = { reset: 'Choose a new password', invite: 'Welcome! Choose your password', change: 'Change password' };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (password.length < MIN_PASSWORD || password !== confirm) return;
    setBusy(true);
    setError('');
    try {
      const sb = await getSupabase();
      const { error: err } = await sb.auth.updateUser({ password });
      if (err) return setError(friendly(err.message));
      setDone(true);
      clearRecovery();
      await refreshMe();
      if (mode !== 'change') navigate('/', { replace: true });
    } finally {
      setBusy(false);
    }
  };

  const type = show ? 'text' : 'password';
  return (
    <AuthCard title={titles[mode]}>
      {mode === 'invite' && <p>You’ve been invited to a team schedule{email ? <> as <strong>{email}</strong></> : null}. Choose a password{publicSettings.googleSignIn && ' or continue with Google'} to finish.</p>}
      {mode === 'invite' && <GoogleButton from="invite" />}
      {done && mode === 'change' ? (
        <>
          <p className="issue warning" role="status" style={{ background: 'var(--ok-bg)', color: 'var(--ok)', borderColor: 'var(--ok)' }}>
            Password changed.
          </p>
          <button className="secondary" onClick={() => navigate('/')}>Back to the app</button>
        </>
      ) : (
        <form onSubmit={submit} noValidate>
          <input type="email" autoComplete="username" value={email ?? ''} readOnly hidden />
          <Field
            id="np-password"
            label="New password"
            type={type}
            autoComplete="new-password"
            value={password}
            onChange={setPassword}
            invalid={password.length > 0 && password.length < MIN_PASSWORD}
            hint={`At least ${MIN_PASSWORD} characters (${password.length}/${MIN_PASSWORD}).`}
          />
          <Field id="np-confirm" label="Type it again" type={type} autoComplete="new-password" value={confirm} onChange={setConfirm} invalid={confirm.length > 0 && confirm !== password} />
          {confirm.length > 0 && confirm !== password && <p className="issue warning">The two passwords don’t match yet.</p>}
          <label style={{ fontWeight: 400 }}>
            <input type="checkbox" checked={show} onChange={(e) => setShow(e.target.checked)} style={{ minHeight: 0, marginRight: 6 }} />
            Show passwords
          </label>
          {error && <p className="issue error" role="alert">{error}</p>}
          <div className="row" style={{ marginTop: 12 }}>
            <button type="submit" disabled={busy || password.length < MIN_PASSWORD || password !== confirm}>
              {busy ? 'Saving…' : 'Save password'}
            </button>
            {mode === 'change' && <button type="button" className="secondary" onClick={() => navigate(-1)}>Cancel</button>}
          </div>
        </form>
      )}
    </AuthCard>
  );
}

// ---------- set up your business ----------
const COMMON_ZONES = [
  'America/New_York', 'America/Chicago', 'America/Denver', 'America/Phoenix', 'America/Los_Angeles',
  'America/Anchorage', 'Pacific/Honolulu',
];

function zoneLabel(tz: string) {
  try {
    const name = new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'long' })
      .formatToParts(new Date())
      .find((p) => p.type === 'timeZoneName')?.value;
    return name ? `${tz.replace(/_/g, ' ')} — ${name}` : tz;
  } catch {
    return tz;
  }
}

export function OnboardingPage() {
  const { email, setUser, signOut } = useAuth();
  const navigate = useNavigate();
  const browserZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const allZones = useMemo(() => {
    const list = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.('timeZone') ?? COMMON_ZONES;
    return list.filter((z) => !COMMON_ZONES.includes(z));
  }, []);
  const [businessName, setBusinessName] = useState('');
  const [yourName, setYourName] = useState('');
  const [timezone, setTimezone] = useState(browserZone || 'America/Chicago');
  const [weekStartsOn, setWeekStartsOn] = useState(7); // Sunday, the usual US calendar week
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const r = await api<{ user: User }>('/auth/onboarding', { method: 'POST', json: { businessName, yourName, timezone, weekStartsOn } });
      setUser(r.user);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthCard title="Set up your business" wide>
      <p>
        Signed in as <strong>{email}</strong>. You’ll be the owner and first admin. You start with a ready-made 24/7 shift
        pattern you can change later.
      </p>
      <div className="issue warning">
        <p style={{ marginTop: 0 }}>
          <strong>Joining a team that already uses Schedule Me Now?</strong> Don’t set up a business. Use the email you were
          invited with, or ask your manager to invite <strong>{email}</strong>.
        </p>
        <button type="button" className="secondary small" onClick={() => void signOut().then(() => navigate('/signin', { replace: true }))}>
          Use a different account
        </button>
      </div>
      <form onSubmit={submit}>
        <Field id="ob-business" label="Business name" value={businessName} onChange={setBusinessName} autoComplete="organization" />
        <Field id="ob-name" label="Your name" value={yourName} onChange={setYourName} autoComplete="name" />
        <div className="field">
          <label htmlFor="ob-tz">Time zone (schedules are shown in this zone)</label>
          <select id="ob-tz" value={timezone} onChange={(e) => setTimezone(e.target.value)} style={{ width: '100%' }}>
            <optgroup label="United States">
              {COMMON_ZONES.map((z) => <option key={z} value={z}>{zoneLabel(z)}</option>)}
            </optgroup>
            <optgroup label="All time zones">
              {allZones.map((z) => <option key={z} value={z}>{z.replace(/_/g, ' ')}</option>)}
            </optgroup>
          </select>
        </div>
        <div className="field">
          <label htmlFor="ob-week">Week starts on</label>
          <WeekStartSelect id="ob-week" value={weekStartsOn} onChange={setWeekStartsOn} />
        </div>
        {error && <p className="issue error" role="alert">{error}</p>}
        <div className="row">
          <button type="submit" disabled={busy || !businessName.trim() || !yourName.trim()}>
            {busy ? 'Creating…' : 'Create business'}
          </button>
        </div>
        <p className="muted" style={{ fontSize: '0.85rem', marginBottom: 0 }}>
          By creating a business, you agree to the <Link to="/terms">Terms of service</Link> and the{' '}
          <Link to="/privacy">Privacy notice</Link>.
        </p>
      </form>
    </AuthCard>
  );
}
