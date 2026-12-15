import { Fragment } from 'react';
import { useQuery } from '@tanstack/react-query';
import { formatMoney } from '@shift/core';
import type { AssignmentPay } from '@shift/core';
import { api } from '../api';
import { fmt } from '../time';
import { DownloadButton } from '../components/ui';

interface EarningsShift extends Omit<AssignmentPay, 'thresholdReachedAt' | 'parts'> {
  shiftName: string;
  localDate: string;
  start: string;
  end: string;
  breakMinutes: number;
  thresholdReachedAt: string | null;
  /** The whole shift, when only part of it falls in this week. */
  shiftStart: string;
  shiftEnd: string;
  shiftHours: number;
  continuesFromLastWeek: boolean;
  continuesIntoNextWeek: boolean;
}
interface WorkerEarnings {
  workerId: string;
  workerName: string;
  currentWageCents: number | null;
  hours: number;
  regularHours: number;
  premiumHours: number;
  overtimeHours: number;
  holidayHours: number;
  regularCents: number | null;
  premiumCents: number | null;
  cents: number | null;
  missingWage: boolean;
  thresholdReachedAt: string | null;
  thresholdShiftName: string | null;
  shifts: EarningsShift[];
}
interface EarningsResponse {
  week: string;
  overtimeWeeklyHours: number;
  premiumMultiplier: number;
  workers: WorkerEarnings[];
}

const h = (n: number) => `${Math.round(n * 100) / 100}h`;
const money = (c: number | null) => (c == null ? '—' : formatMoney(c));
/** Same local day, treating an end at exactly midnight as the end of the start day ("8:00 PM–12:00 AM"). */
const sameDay = (start: string, end: string) =>
  fmt(start, 'yyyy-MM-dd') === fmt(new Date(end).getTime() - 1, 'yyyy-MM-dd');

/**
 * One worker's week: every shift in time order with hours paid at the hourly wage and at
 * the overtime wage (1.5×), a running weekly total, and a marker where 40 hours were reached.
 */
export function WorkerEarningsReport({ week, workerId, onWorker }: { week: string; workerId: string | null; onWorker: (id: string) => void }) {
  const q = useQuery({ queryKey: ['earnings', week], queryFn: () => api<EarningsResponse>(`/reports/earnings?week=${week}`) });
  if (q.isLoading) return <p>Loading…</p>;
  if (q.error || !q.data) return <p className="issue error">Couldn't load earnings.</p>;
  const { workers, overtimeWeeklyHours: limit } = q.data;
  // Default to the first worker who worked this week.
  const w = workers.find((x) => x.workerId === workerId) ?? workers.find((x) => x.shifts.length) ?? workers[0];
  if (!w) return <p className="muted">No workers yet.</p>;
  const rates = [...new Set(w.shifts.map((s) => s.rateCents).filter((r): r is number => r != null))];
  const oneRate = rates.length === 1 ? rates[0] : null;

  return (
    <section aria-labelledby="earn-h" className="earnings-report">
      <div className="toolbar no-print">
        <label htmlFor="earn-worker" style={{ fontWeight: 600 }}>Worker</label>
        <select id="earn-worker" value={w.workerId} onChange={(e) => onWorker(e.target.value)}>
          {workers.map((x) => (
            <option key={x.workerId} value={x.workerId}>
              {x.workerName}
              {x.shifts.length ? ` — ${h(x.hours)}` : ''}
            </option>
          ))}
        </select>
        <button className="secondary" onClick={() => window.print()}>Print</button>
        <DownloadButton path="/reports/earnings/export/csv" params={{ week, workerId: w.workerId }}>
          Export CSV
        </DownloadButton>
        <DownloadButton path="/reports/earnings/export/csv" params={{ week }} title="Every worker who worked this week">
          Export CSV (all workers)
        </DownloadButton>
      </div>

      <h2 id="earn-h" style={{ marginBottom: 4 }}>{w.workerName}</h2>
      <p className="muted" style={{ marginTop: 0 }}>
        Hourly wage {w.currentWageCents == null ? 'not set' : `${formatMoney(w.currentWageCents)}/h`} · overtime after {limit}h a week and
        holiday hours are paid at time and a half.
      </p>

      {w.shifts.length === 0 ? (
        <p className="muted">No shifts this week.</p>
      ) : (
        <>
          <div className="grid-2 earn-cards" style={{ marginBottom: 16 }}>
            <div className="card">
              <div className="muted">Paid at hourly wage</div>
              <strong className="big">{h(w.regularHours)}</strong>
              <div>{money(w.regularCents)}{oneRate != null && <span className="muted"> at {formatMoney(oneRate)}/h</span>}</div>
            </div>
            <div className="card earn-ot">
              <div className="muted">Paid at overtime wage (1.5×)</div>
              <strong className="big">{h(w.premiumHours)}</strong>
              <div>
                {money(w.premiumCents)}
                {oneRate != null && <span className="muted"> at {formatMoney(Math.round(oneRate * 1.5))}/h</span>}
              </div>
              {w.premiumHours > 0 && (
                <div className="muted" style={{ fontSize: '0.9rem' }}>
                  {[w.overtimeHours > 0 && `${h(w.overtimeHours)} over ${limit}h`, w.holidayHours > 0 && `${h(w.holidayHours)} on holidays`].filter(Boolean).join(' · ')}
                </div>
              )}
            </div>
            <div className="card">
              <div className="muted">Total</div>
              <strong className="big">{money(w.cents)}</strong>
              <div className="muted">{h(w.hours)} paid</div>
            </div>
            <div className="card">
              <div className="muted">{limit} hours reached</div>
              {w.thresholdReachedAt ? (
                <>
                  <strong className="big">{fmt(w.thresholdReachedAt, 'ccc h:mm a')}</strong>
                  <div className="muted">{fmt(w.thresholdReachedAt, 'LLL d')} · during {w.thresholdShiftName}</div>
                </>
              ) : (
                <>
                  <strong className="big">Not reached</strong>
                  <div className="muted">{h(Math.max(0, limit - w.hours))} to go</div>
                </>
              )}
            </div>
          </div>
          {w.missingWage && <p className="issue warning">Some shifts have no hourly wage, so their earnings are missing. Set the wage on the Workers page.</p>}

          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Day</th><th>Shift</th><th>Time</th><th>Paid hours</th><th>Week total</th>
                  <th>At hourly wage</th><th>At overtime wage (1.5×)</th><th>Earnings</th>
                </tr>
              </thead>
              <tbody>
                {w.shifts.map((s) => {
                  const reached = s.thresholdReachedAt;
                  const midShift = reached && reached !== s.end;
                  return (
                    <Fragment key={s.assignmentId}>
                      <tr className={s.premiumHours > 0 ? 'earn-row-ot' : undefined}>
                        <td>{fmt(s.start, 'ccc LLL d')}</td>
                        <td>{s.shiftName}</td>
                        <td>
                          {/* The day is in the first column; show just the times (and the end day if it runs past midnight). */}
                          {fmt(s.start, 'h:mm a')}–{fmt(s.end, sameDay(s.start, s.end) ? 'h:mm a' : 'ccc h:mm a')}
                          {s.breakMinutes > 0 && <div className="muted" style={{ fontSize: '0.85rem' }}>{s.breakMinutes} min unpaid break</div>}
                          {s.continuesIntoNextWeek && (
                            <div className="muted" style={{ fontSize: '0.85rem' }}>
                              Shift runs to {fmt(s.shiftEnd, 'ccc h:mm a')}; the {h(s.shiftHours - s.hours)} after midnight count toward next week.
                            </div>
                          )}
                          {s.continuesFromLastWeek && (
                            <div className="muted" style={{ fontSize: '0.85rem' }}>
                              Shift started {fmt(s.shiftStart, 'ccc h:mm a')}; only the hours from midnight count this week.
                            </div>
                          )}
                        </td>
                        <td>{h(s.hours)}</td>
                        <td>{h(s.weekHoursAfter)}</td>
                        <td>
                          {s.regularHours > 0 ? h(s.regularHours) : '—'}
                          {s.regularCents != null && s.regularHours > 0 && <div className="muted">{money(s.regularCents)}</div>}
                        </td>
                        <td className={s.premiumHours > 0 ? 'earn-ot-cell' : undefined}>
                          {s.premiumHours > 0 ? (
                            <>
                              {h(s.premiumHours)}
                              <div className="muted">
                                {money(s.premiumCents)}
                                {s.holidayHours > 0 && ` · ${h(s.holidayHours)} holiday`}
                              </div>
                            </>
                          ) : (
                            '—'
                          )}
                        </td>
                        <td>{s.cents == null ? <span className="muted">No wage set</span> : money(s.cents)}</td>
                      </tr>
                      {reached && (
                        <tr className="earn-marker">
                          <td colSpan={8}>
                            ⏱ <strong>{limit} hours reached</strong> {fmt(reached, 'ccc LLL d, h:mm a')}
                            {midShift ? ` (during ${s.shiftName})` : ` (end of ${s.shiftName})`}. Every hour after this is paid at the overtime wage.
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
              <tfoot>
                <tr>
                  <th colSpan={3}>Week total</th>
                  <th>{h(w.hours)}</th>
                  <th />
                  <th>{h(w.regularHours)}<div>{money(w.regularCents)}</div></th>
                  <th>{h(w.premiumHours)}<div>{money(w.premiumCents)}</div></th>
                  <th>{money(w.cents)}</th>
                </tr>
              </tfoot>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
