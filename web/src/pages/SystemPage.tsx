import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api';
import { errorText } from '../components/ui';
import { useStackLabels } from '../components/stackTable';
import { fmt } from '../time';

interface Account {
  id: string;
  name: string;
  email: string;
  role: 'SUPERVISOR' | 'WORKER';
  isOwner: boolean;
  createdAt: string;
  invited: boolean;
  lastSignInAt: string | null;
}
interface Business {
  id: string;
  name: string;
  createdAt: string;
  accounts: Account[];
}
interface SystemAccounts {
  businesses: Business[];
  /** Signed up, but never set up a business. */
  noBusiness: { email: string; emailConfirmed: boolean; lastSignInAt: string | null }[];
}

type RoleFilter = 'ALL' | 'SUPERVISOR' | 'WORKER';
const FILTERS: [RoleFilter, string][] = [['ALL', 'All'], ['SUPERVISOR', 'Admins'], ['WORKER', 'Workers']];
const QUIET_DAYS = 30;

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const day = (iso: string) => fmt(iso, 'LLL d, yyyy');

function LastSignIn({ at, invited = false }: { at: string | null; invited?: boolean }) {
  if (!at) return <span className="badge warn">{invited ? 'Invited, never signed in' : 'Never signed in'}</span>;
  const quiet = Date.now() - Date.parse(at) > QUIET_DAYS * 86_400_000;
  return <>{day(at)} {quiet && <span className="badge warn">Over {QUIET_DAYS} days ago</span>}</>;
}

/** Every business's accounts, for the person who runs the service. View-only. */
export function SystemPage() {
  const q = useQuery({ queryKey: ['system-accounts'], queryFn: () => api<SystemAccounts>('/system/accounts'), staleTime: 60_000 });
  const [search, setSearch] = useState('');
  const [role, setRole] = useState<RoleFilter>('ALL');

  const words = search.trim().toLowerCase();
  const filtering = words !== '' || role !== 'ALL';
  const shown = useMemo(
    () =>
      (q.data?.businesses ?? [])
        .map((b) => ({
          ...b,
          matches: b.accounts.filter(
            (a) => (role === 'ALL' || a.role === role) && [a.name, a.email, b.name].some((t) => t.toLowerCase().includes(words)),
          ),
        }))
        // A business with no accounts still shows until a filter is on.
        .filter((b) => b.matches.length > 0 || !filtering),
    [q.data, words, role, filtering],
  );
  const strays = role === 'ALL' ? (q.data?.noBusiness ?? []).filter((s) => s.email.includes(words)) : [];
  const all = (q.data?.businesses ?? []).flatMap((b) => b.accounts);
  const admins = all.filter((a) => a.role === 'SUPERVISOR').length;

  return (
    <>
      <h1 style={{ marginBottom: 4 }}>System</h1>
      <p className="muted" style={{ marginTop: 0 }}>
        Every account in every business. View only. Last sign-in is when someone last typed their password or opened an
        email link; people who stay signed in keep an older date.
      </p>
      {q.error && <p className="issue error" role="alert">{errorText(q.error)}</p>}
      {q.isLoading && <p role="status">Loading accounts…</p>}
      {q.data && (
        <>
          <p>
            <strong>{plural(q.data.businesses.length, 'business', 'businesses')}</strong> · {plural(admins, 'admin')} ·{' '}
            {plural(all.length - admins, 'worker sign-in')}
          </p>
          <div className="toolbar">
            <input
              type="search"
              aria-label="Search by name, email or business"
              placeholder="Search name, email or business"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              style={{ flex: '1 1 220px', maxWidth: 360 }}
            />
            <div className="row" role="group" aria-label="Show">
              {FILTERS.map(([value, label]) => (
                <button key={value} className={role === value ? 'small' : 'small secondary'} aria-pressed={role === value} onClick={() => setRole(value)}>
                  {label}
                </button>
              ))}
            </div>
          </div>
          {shown.length + strays.length === 0 && <p role="status">No accounts match.</p>}
          {shown.map((b) => (
            <section key={b.id} aria-label={b.name}>
              <h2 style={{ marginBottom: 0 }}>{b.name}</h2>
              <p className="muted" style={{ margin: '2px 0 8px' }}>
                {plural(b.accounts.length, 'account')} · since {day(b.createdAt)}
              </p>
              {b.matches.length > 0 && <AccountsTable accounts={b.matches} />}
            </section>
          ))}
          {strays.length > 0 && (
            <section aria-label="No business yet">
              <h2 style={{ marginBottom: 0 }}>No business yet</h2>
              <p className="muted" style={{ margin: '2px 0 8px' }}>Signed up, but not part of any business.</p>
              <ul>
                {strays.map((s) => (
                  <li key={s.email} style={{ overflowWrap: 'anywhere' }}>
                    {s.email} · {s.emailConfirmed ? <LastSignIn at={s.lastSignInAt} /> : <span className="badge warn">Email not confirmed</span>}
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
    </>
  );
}

function AccountsTable({ accounts }: { accounts: Account[] }) {
  const ref = useStackLabels<HTMLTableElement>();
  return (
    <div className="table-wrap">
      <table className="stack" ref={ref}>
        <thead>
          <tr><th>Name</th><th>Email</th><th>Role</th><th>Joined</th><th>Last sign-in</th></tr>
        </thead>
        <tbody>
          {accounts.map((a) => (
            <tr key={a.id}>
              <td>{a.name}</td>
              <td>{a.email}</td>
              <td>{a.role === 'WORKER' ? 'Worker' : a.isOwner ? 'Admin (owner)' : 'Admin'}</td>
              <td>{day(a.createdAt)}</td>
              <td><LastSignIn at={a.lastSignInAt} invited={a.invited} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
