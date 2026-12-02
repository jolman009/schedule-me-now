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

/** 24/7 horizontal timeline: green = covered, purple stripes = handoff overlap, red = gap. */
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
          {coverage.fullyCovered ? ' · ✓ site staffed every minute' : ''}
        </span>
      </div>
      <div className="timeline" role="img" aria-label={`Coverage timeline: ${coverage.coveragePct}% covered, ${coverage.gaps.length} gaps`}>
        {coverage.segments.map((s) => (
          <div
            key={s.start}
            className={`seg ${s.count === 0 ? 'c0' : s.count === 1 ? 'c1' : 'c2'}`}
            style={{ left: `${pct(s.start)}%`, width: `${pct(s.end) - pct(s.start)}%` }}
            title={`${fmtRange(s.start, s.end)}: ${s.count} on site`}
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
