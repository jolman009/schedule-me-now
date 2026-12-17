import { EARLY_START_LABEL } from '@shift/core';
import type { Coverage } from '../types';
import { DateTime } from 'luxon';
import { useId, useState } from 'react';
import { fmt, fmtRange, getWeekStart, hours, inTz } from '../time';

/**
 * Remembers whether a panel is minimized, per browser, so the choice survives a reload.
 * Only the display changes: nothing here touches shifts or coverage data.
 */
function useCollapsed(key: string): [boolean, () => void] {
  const storageKey = `collapsed:${key}`;
  const [collapsed, setCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem(storageKey) === '1';
    } catch {
      return false; // storage blocked (e.g. private mode): just start expanded
    }
  });
  const toggle = () =>
    setCollapsed((c) => {
      const next = !c;
      try {
        if (next) localStorage.setItem(storageKey, '1');
        else localStorage.removeItem(storageKey);
      } catch {
        /* ignore: the toggle still works for this visit */
      }
      return next;
    });
  return [collapsed, toggle];
}

/** Small minimize / expand button shown in the top-right of an alert panel. */
function CollapseButton({ collapsed, onClick, controls, label }: { collapsed: boolean; onClick: () => void; controls: string; label: string }) {
  return (
    <button
      type="button"
      className="collapse-btn"
      onClick={onClick}
      aria-expanded={!collapsed}
      aria-controls={controls}
      title={collapsed ? `Show ${label}` : `Minimize ${label}`}
    >
      {collapsed ? 'Show ▾' : 'Minimize ▴'}
    </button>
  );
}

/** Prominent GAP alerts with exact start/end. Can be minimized to a one-line summary. */
export function GapAlerts({ coverage }: { coverage: Coverage }) {
  const [collapsed, toggle] = useCollapsed('gaps');
  if (!coverage.gaps.length) return null;
  return (
    <div className={`gap-alert collapsible${collapsed ? ' is-collapsed' : ''}`} role="alert" aria-live="assertive">
      <div className="collapsible-head">
        <span>
          <span className="gap-word">GAP</span>
          {coverage.gaps.length === 1 ? '1 period' : `${coverage.gaps.length} periods`} with NO ONE on site{collapsed ? '' : ':'}
        </span>
        <CollapseButton collapsed={collapsed} onClick={toggle} controls="gap-list" label="gap list" />
      </div>
      {!collapsed && (
        <ul id="gap-list">
          {coverage.gaps.map((g) => (
            <li key={g.start}>
              {fmtRange(g.start, g.end)} — {hours(g.minutes)}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Shifts with fewer people than they need. Separate from GAPs: someone may still be on site. */
export function UnderstaffedAlerts({ coverage }: { coverage: Coverage }) {
  const [collapsed, toggle] = useCollapsed('understaffed');
  if (!coverage.understaffed?.length) return null;
  return (
    <div className={`issue warning collapsible${collapsed ? ' is-collapsed' : ''}`} role="status">
      <div className="collapsible-head">
        <span>
          <strong>Understaffed:</strong> {coverage.understaffed.length === 1 ? '1 shift needs' : `${coverage.understaffed.length} shifts need`} more people
        </span>
        <CollapseButton collapsed={collapsed} onClick={toggle} controls="understaffed-list" label="understaffed list" />
      </div>
      {!collapsed && (
        <ul id="understaffed-list" style={{ margin: '4px 0 0', paddingLeft: 20 }}>
          {coverage.understaffed.map((u) => <li key={u.shiftId}>{u.label}</li>)}
        </ul>
      )}
    </div>
  );
}

/** Horizontal timeline: green = covered, purple stripes = handoff overlap, red = gap, grey = closed. */
export function CoverageTimeline({ coverage }: { coverage: Coverage }) {
  // Phones: the bar and legend are folded away until asked for; the % and any GAP warnings stay visible.
  const [details, setDetails] = useState(false);
  const detailsId = useId();
  const total = coverage.windowEnd - coverage.windowStart;
  const pct = (t: number) => ((t - coverage.windowStart) / total) * 100;
  const ticks: number[] = [];
  // A tick at every local midnight inside the window (DST-safe: calendar days, not 24h steps).
  // For long ranges (month view) only label the first day of each week, so labels don't pile up.
  const long = total > 10 * 24 * 3600_000;
  let d = inTz(coverage.windowStart).startOf('day').plus({ days: 1 });
  for (let i = 0; i < 60 && d.toMillis() < coverage.windowEnd; i++) {
    if (!long || d.weekday === getWeekStart()) ticks.push(d.toMillis());
    d = d.plus({ days: 1 });
  }
  return (
    <div>
      <div className="coverage-summary">
        <span className={`coverage-pct ${coverage.fullyCovered ? 'full' : 'partial'}`}>
          {coverage.coveragePct}% coverage
        </span>
        <span className="muted">
          {fmtRange(coverage.windowStart, coverage.windowEnd)} · target 100%
          {coverage.fullyCovered ? (coverage.coverageMode === 'custom' ? ' · ✓ staffed every open minute' : ' · ✓ site staffed every minute') : ''}
        </span>
        <button
          type="button"
          className="secondary small phone-only"
          aria-expanded={details}
          aria-controls={detailsId}
          onClick={() => setDetails((d) => !d)}
        >
          {details ? 'Hide coverage details' : 'Coverage details'}
        </button>
      </div>
      <div id={detailsId} className={`cov-details${details ? ' open' : ''}`}>
      <div className="timeline" role="img" aria-label={`Coverage timeline: ${coverage.coveragePct}% covered, ${coverage.gaps.length} gaps`}>
        {(coverage.closed ?? []).map((c) => (
          <div
            key={`closed-${c.start}`}
            className="seg closed"
            style={{ left: `${pct(c.start)}%`, width: `${pct(c.end) - pct(c.start)}%` }}
            title={`${fmtRange(c.start, c.end)}: closed`}
          />
        ))}
        {coverage.segments.filter((s) => s.count > 0).map((s) => (
          <div
            key={s.start}
            className={`seg ${s.count === 1 ? 'c1' : 'c2'}`}
            style={{ left: `${pct(s.start)}%`, width: `${pct(s.end) - pct(s.start)}%` }}
            title={`${fmtRange(s.start, s.end)}: ${s.count} on site`}
          />
        ))}
        {/* Only empty minutes inside the coverage hours are gaps; empty closed hours stay grey. */}
        {coverage.gaps.map((g) => (
          <div
            key={`gap-${g.start}`}
            className="seg c0"
            style={{ left: `${pct(g.start)}%`, width: `${pct(g.end) - pct(g.start)}%` }}
            title={`${fmtRange(g.start, g.end)}: GAP, nobody on site`}
          />
        ))}
      </div>
      <div className="timeline-labels" aria-hidden="true">
        {ticks.map((tk) => (
          <span key={tk} style={{ left: `${pct(tk)}%` }}>
            {long ? fmt(tk, 'LLL d') : <>{fmt(tk, 'ccc')}<span className="hide-sm"> 12AM</span></>}
          </span>
        ))}
      </div>
      <div className="legend">
        <span><i style={{ background: '#16a34a' }} />1 on site</span>
        <span><i style={{ background: 'repeating-linear-gradient(45deg,#15803d 0 4px,#6d28d9 4px 8px)' }} />2+ on site (planned handoff)</span>
        <span><i style={{ background: 'repeating-linear-gradient(45deg,#b91c1c 0 4px,#fff 4px 6px)' }} />GAP — nobody on site</span>
        {coverage.closed?.length > 0 && <span><i className="closed-swatch" />Closed (outside coverage hours)</span>}
      </div>
      </div>
    </div>
  );
}

export function EarlyStartList({ coverage }: { coverage: Coverage }) {
  if (!coverage.earlyStarts.length) return null;
  return (
    <div className="card" style={{ marginTop: 12 }}>
      <h3 style={{ marginTop: 0 }}>Early starts ({EARLY_START_LABEL})</h3>
      <ul>
        {coverage.earlyStarts.map((e) => (
          <li key={e.assignmentId}>
            <strong>{e.workerName}</strong>: {fmtRange(e.start, e.end)} — {hours(e.minutes)}{' '}
            <span className="badge early">{EARLY_START_LABEL}</span>
            {e.handoffs.map((h) => (
              <div key={h.withAssignmentId} className="muted">
                Planned handoff overlap with {h.withWorkerName}: {fmtRange(h.start, h.end)} ({hours(h.minutes)}) — not a conflict
              </div>
            ))}
          </li>
        ))}
      </ul>
    </div>
  );
}
