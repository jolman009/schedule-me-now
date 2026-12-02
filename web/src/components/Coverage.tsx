import { EARLY_START_LABEL } from '@shift/core';
import type { Coverage } from '../types';
import { DateTime } from 'luxon';
import { fmt, fmtRange, getWeekStart, hours, inTz } from '../time';

/** Prominent GAP alerts with exact start/end. */
export function GapAlerts({ coverage }: { coverage: Coverage }) {
  if (!coverage.gaps.length) return null;
  return (
    <div className="gap-alert" role="alert" aria-live="assertive">
      <span className="gap-word">GAP</span>
      {coverage.gaps.length === 1 ? '1 period' : `${coverage.gaps.length} periods`} with NO ONE on site:
      <ul>
        {coverage.gaps.map((g) => (
          <li key={g.start}>
            {fmtRange(g.start, g.end)} — {hours(g.minutes)}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Shifts with fewer people than they need. Separate from GAPs: someone may still be on site. */
export function UnderstaffedAlerts({ coverage }: { coverage: Coverage }) {
  if (!coverage.understaffed?.length) return null;
  return (
    <div className="issue warning" role="status">
      <strong>Understaffed:</strong> {coverage.understaffed.length === 1 ? '1 shift needs' : `${coverage.understaffed.length} shifts need`} more people
      <ul style={{ margin: '4px 0 0', paddingLeft: 20 }}>
        {coverage.understaffed.map((u) => <li key={u.shiftId}>{u.label}</li>)}
      </ul>
    </div>
  );
}

/** Horizontal timeline: green = covered, purple stripes = handoff overlap, red = gap, grey = closed. */
export function CoverageTimeline({ coverage }: { coverage: Coverage }) {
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
      </div>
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
