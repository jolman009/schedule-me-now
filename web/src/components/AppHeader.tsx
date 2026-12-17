import { useEffect, useRef, useState } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import { BrandMark } from './Brand';
import { AttentionBadge } from '../pages/AttentionPage';

interface Props {
  organizationName: string;
  userName: string;
  isAdmin: boolean;
  onSignOut: () => void;
}

interface Link {
  to: string;
  label: string;
  end?: boolean;
  badge?: boolean;
}

/** Admin pages, grouped the way the phone menu shows them. The wide menu lists them in its own order. */
const GROUPS: { title: string; links: Link[] }[] = [
  {
    title: 'Today',
    links: [
      { to: '/', label: 'Schedule', end: true },
      { to: '/attention', label: 'Needs attention', badge: true },
      { to: '/punches', label: 'Time punches' },
    ],
  },
  {
    title: 'People',
    links: [
      { to: '/workers', label: 'Workers' },
      { to: '/time-off', label: 'Time off' },
      { to: '/shift-requests', label: 'Shift requests' },
    ],
  },
  { title: 'Records', links: [{ to: '/reports', label: 'Reports' }, { to: '/activity', label: 'Activity' }] },
  {
    title: 'Setup',
    links: [
      { to: '/templates', label: 'Templates' },
      { to: '/settings', label: 'Settings' },
      { to: '/admins', label: 'Admins' },
    ],
  },
];

const WIDE_ORDER = ['/', '/attention', '/workers', '/templates', '/reports', '/punches', '/time-off', '/shift-requests', '/activity', '/settings', '/admins'];
const ALL = GROUPS.flatMap((g) => g.links);
const ADMIN_LINKS = WIDE_ORDER.map((to) => ALL.find((l) => l.to === to)!);
const WORKER_LINKS: Link[] = [{ to: '/', label: 'My shifts', end: true }];

function Item({ link, onClick }: { link: Link; onClick?: () => void }) {
  return (
    <NavLink to={link.to} end={link.end} onClick={onClick}>
      {link.label}
      {link.badge && <AttentionBadge />}
    </NavLink>
  );
}

/**
 * Wide screens: the full menu in the header.
 * Phones, tablets and narrow windows (1100px and under): one row with a Menu button that opens a side panel.
 */
export function AppHeader({ organizationName, userName, isAdmin, onSignOut }: Props) {
  const [open, setOpen] = useState(false);
  const panel = useRef<HTMLDialogElement>(null);
  const closeBtn = useRef<HTMLButtonElement>(null);
  const { pathname } = useLocation();

  useEffect(() => {
    const d = panel.current;
    if (!d) return;
    if (open && !d.open) {
      d.showModal();
      closeBtn.current?.focus();
    }
    if (!open && d.open) d.close();
  }, [open]);

  // Going to another page (including the browser's back button) closes the panel.
  useEffect(() => setOpen(false), [pathname]);

  const close = () => setOpen(false);
  const role = isAdmin ? 'Admin' : 'Worker';

  return (
    <>
    <header className="app-header">
      <span className="brand"><BrandMark size={28} /> <span className="brand-name">{organizationName}</span></span>

      <nav aria-label="Main" className="wide-only">
        {(isAdmin ? ADMIN_LINKS : WORKER_LINKS).map((l) => <Item key={l.to} link={l} />)}
      </nav>
      <span className="wide-only">{userName} ({role})</span>
      <NavLink to="/account/password" className="header-link wide-only">Change password</NavLink>
      <button className="link wide-only" onClick={onSignOut}>Sign out</button>

      <button
        className="menu-btn narrow-only"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls="side-panel"
        onClick={() => setOpen(true)}
      >
        <svg aria-hidden="true" width="20" height="20" viewBox="0 0 20 20"><path d="M3 5h14M3 10h14M3 15h14" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg>
        Menu
        {isAdmin && <AttentionBadge />}
      </button>
    </header>

      <dialog
        id="side-panel"
        ref={panel}
        className="side-panel"
        aria-label="Menu"
        onClose={close}
        // A click on the dimmed area outside the panel lands on the dialog itself.
        onClick={(e) => { if (e.target === e.currentTarget) close(); }}
      >
        <div className="side-panel-body">
          <div className="side-panel-head">
            <span className="brand"><BrandMark size={24} /> <span className="brand-name">{organizationName}</span></span>
            <button ref={closeBtn} className="link close-btn" onClick={close} aria-label="Close menu">
              <svg aria-hidden="true" width="20" height="20" viewBox="0 0 20 20"><path d="M5 5l10 10M15 5L5 15" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg>
            </button>
          </div>
          <nav aria-label="Main">
            {isAdmin ? (
              GROUPS.map((g) => (
                <section key={g.title}>
                  <h2>{g.title}</h2>
                  {g.links.map((l) => <Item key={l.to} link={l} onClick={close} />)}
                </section>
              ))
            ) : (
              <section>{WORKER_LINKS.map((l) => <Item key={l.to} link={l} onClick={close} />)}</section>
            )}
            <section>
              <h2>Your account</h2>
              <p className="who">{userName} ({role})</p>
              <NavLink to="/account/password" onClick={close}>Change password</NavLink>
              <button className="link" onClick={() => { close(); onSignOut(); }}>Sign out</button>
            </section>
          </nav>
        </div>
      </dialog>
    </>
  );
}
