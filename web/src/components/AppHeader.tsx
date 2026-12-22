import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import { BrandMark } from './Brand';
import { AttentionBadge } from '../pages/AttentionPage';

interface Props {
  organizationName: string;
  userName: string;
  isAdmin: boolean;
  /** Runs the service itself: gets a System link to every business's accounts. */
  isSystemAdmin: boolean;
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
export function AppHeader({ organizationName, userName, isAdmin, isSystemAdmin, onSignOut }: Props) {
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
      <AccountMenu userName={userName} role={role} isAdmin={isAdmin} isSystemAdmin={isSystemAdmin} onSignOut={onSignOut} />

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
              {isSystemAdmin && <NavLink to="/system" onClick={close}>System</NavLink>}
              {isAdmin && <NavLink to="/account/alerts" onClick={close}>Alerts on this device</NavLink>}
              <NavLink to="/account/password" onClick={close}>Change password</NavLink>
              <button className="link" onClick={() => { close(); onSignOut(); }}>Sign out</button>
            </section>
          </nav>
        </div>
      </dialog>
    </>
  );
}

/** Wide screens: your name, Alerts on this device, Change password and Sign out behind one Account button, so the page links fit on one row. */
function AccountMenu({ userName, role, isAdmin, isSystemAdmin, onSignOut }: { userName: string; role: string; isAdmin: boolean; isSystemAdmin: boolean; onSignOut: () => void }) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();
  const { pathname } = useLocation();

  const items = () => Array.from(menu.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);
  const close = (focusButton = false) => {
    setOpen(false);
    if (focusButton) btn.current?.focus();
  };

  useEffect(() => setOpen(false), [pathname]);
  useEffect(() => {
    if (!open) return;
    items()[0]?.focus();
    const onDown = (e: MouseEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  const onKey = (e: KeyboardEvent) => {
    const list = items();
    const i = list.indexOf(document.activeElement as HTMLElement);
    if (e.key === 'Escape') {
      e.preventDefault();
      close(true);
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const next = e.key === 'ArrowDown' ? (i + 1) % list.length : (i - 1 + list.length) % list.length;
      list[next]?.focus();
    } else if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      list[e.key === 'Home' ? 0 : list.length - 1]?.focus();
    } else if (e.key === 'Tab') {
      setOpen(false);
    }
  };

  return (
    <div className="account-menu wide-only" ref={wrap}>
      <button
        ref={btn}
        className="account-btn"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls="account-menu"
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' && !open) {
            e.preventDefault();
            setOpen(true);
          }
        }}
      >
        <svg aria-hidden="true" width="18" height="18" viewBox="0 0 20 20"><circle cx="10" cy="7" r="3.5" fill="none" stroke="currentColor" strokeWidth="2" /><path d="M3.5 17c1.2-3 3.6-4.5 6.5-4.5s5.3 1.5 6.5 4.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg>
        Account
        <svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12"><path d="M2.5 4.5L6 8l3.5-3.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>
      </button>
      {open && (
        <div id="account-menu" ref={menu} role="menu" aria-label="Account" className="account-pop" onKeyDown={onKey}>
          <p className="who">
            <strong>{userName}</strong>
            <span className="muted">{role}</span>
          </p>
          {isSystemAdmin && <button role="menuitem" tabIndex={-1} onClick={() => { close(); navigate('/system'); }}>System</button>}
          {isAdmin && <button role="menuitem" tabIndex={-1} onClick={() => { close(); navigate('/account/alerts'); }}>Alerts on this device</button>}
          <button role="menuitem" tabIndex={-1} onClick={() => { close(); navigate('/account/password'); }}>Change password</button>
          <button role="menuitem" tabIndex={-1} onClick={() => { close(); onSignOut(); }}>Sign out</button>
        </div>
      )}
    </div>
  );
}
