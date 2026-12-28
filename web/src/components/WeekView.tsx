import { useEffect, useMemo, useRef, useState } from 'react';
import { EARLY_START_LABEL, coverageDays, dayFilled, formatMoney, placeBars, weekTimeline, type CoveragePart, type TimelineBar, type TimelineRow } from '@shift/core';
import type { Coverage, Shift, Worker } from '../types';
import { compactRange, dstDayLabel, fmtRange, getTz, getWeekStart, hours, localDay, todayLocal } from '../time';

interface Props {
  weekStart: string;
  shifts: Shift[];
  workers: Worker[];
  coverage?: Coverage;
  overtimeWeeklyHours: number;
  onOpenShift: (shiftId: string) => void;
  /** An empty spot in someone's row: give them a shift that day, starting around `startMinute`. */
  onGiveShift: (workerId: string, date: string, startMinute: number) => void;
  onAddShift: (date: string) => void;
  onDropWorker: (shiftId: string, workerId: string) => void;
}

const DAY = 1440;
const pct = (min: number) => `${(min / DAY) * 100}%`;
let pen: CanvasRenderingContext2D | null = null;
/** How wide a bar's hours are in pixels (bold 12px, as in .tl-bar), with a little space around them. */
function textWidth(label: string) {
  pen ??= document.createElement('canvas').getContext('2d');
  if (!pen) return label.length * 7 + 10;
  pen.font = `700 12px ${getComputedStyle(document.body).fontFamily}`;
  return Math.ceil(pen.measureText(label).width) + 8;
}
const hoursText = (h: number) => `${Number.isInteger(h) ? h : h.toFixed(1)}h`;
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
const DEFAULT_START = 9 * 60;

/** The width of an element, kept up to date. Starts at a typical day's width. */
function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(150);
  useEffect(() => {
    if (!ref.current) return;
    const seen = new ResizeObserver(([e]) => e.contentRect.width > 0 && setWidth(Math.round(e.contentRect.width)));
    seen.observe(ref.current);
    return () => seen.disconnect();
  }, []);
  return [ref, width] as const;
}

const flagsOf = (b: TimelineBar) => [b.calledOut && 'called out', b.doubleBooked && 'double-booked', b.duringTimeOff && 'during time off'].filter((f): f is string => !!f);

/** How many people are on site through one day, with gaps in red. */
function CoverageLine({ parts, width }: { parts: CoveragePart[]; width: number }) {
  const time = (min: number) => localDay('2026-01-01').plus({ minutes: min }).toFormat('h:mm a');
  const what = (p: CoveragePart) => (p.kind === 'gap' ? 'GAP, nobody on site' : p.kind === 'closed' ? 'closed' : `${p.count} on site`);
  const label = parts.map((p) => `${time(p.startMinute)} – ${time(p.endMinute)}: ${what(p)}`);
  return (
    <>
      <div className="tl-cover" role="img" aria-label={label.join('; ') || 'No coverage information'}>
        {parts.map((p, i) => {
          const px = ((p.endMinute - p.startMinute) / DAY) * width;
          return (
            <span key={p.startMinute} className={p.kind === 'on' ? `on${Math.min(p.count, 3)}` : p.kind} style={{ left: pct(p.startMinute), width: pct(p.endMinute - p.startMinute) }} title={label[i]}>
              {p.kind === 'gap' ? px >= 34 && <b>GAP</b> : p.kind === 'on' && px >= 10 && p.count}
            </span>
          );
        })}
      </div>
      <div className="tl-axis" aria-hidden="true">
        {['12a', '6a', '12p', '6p', '12a'].map((t, i) => (
          <span key={i}>{t}</span>
        ))}
      </div>
    </>
  );
}

interface LineProps {
  bars: TimelineBar[];
  width: number;
  /** Whose row it is (none for open shifts). */
  worker?: TimelineRow['worker'];
  /** Show the hours on every part, not just the longest (phones show one day at a time). */
  labelAll?: boolean;
  timeOff?: boolean;
  onOpenShift: (shiftId: string) => void;
  onDropWorker?: (shiftId: string, workerId: string) => void;
  /** Click on an empty part of the line. */
  empty?: { label: string; onClick: (startMinute: number) => void };
}

/** One row's bars on one day, midnight to midnight. */
function DayLine({ bars, width, worker, labelAll, timeOff, onOpenShift, onDropWorker, empty }: LineProps) {
  const [over, setOver] = useState<string | null>(null);
  const label = (b: TimelineBar) =>
    b.kind === 'early' || !(b.labelled || labelAll) ? '' : `${flagsOf(b).length ? '! ' : ''}${compactRange(b.start, b.end)}${b.spots > 1 ? ` ×${b.spots}` : ''}`;
  const places = placeBars(bars.map((b) => ({ startMinute: b.startMinute, endMinute: b.endMinute, label: label(b) })), width, textWidth);
  const lanes = Math.max(1, ...places.map((p) => p.lane + 1));

  return (
    <div className={`tl-line ${timeOff ? 'time-off' : ''}`} style={{ ['--lanes' as string]: lanes }}>
      {timeOff && !bars.length && <span className="tl-off">Time off</span>}
      {empty && (
        <button
          className="tl-empty"
          aria-label={empty.label}
          title={empty.label}
          onClick={(e) => {
            // The hour that was clicked; from the keyboard there isn't one.
            const box = e.currentTarget.getBoundingClientRect();
            empty.onClick(e.detail === 0 ? DEFAULT_START : Math.min(23, Math.max(0, Math.floor(((e.clientX - box.left) / box.width) * 24))) * 60);
          }}
        >
          <span aria-hidden="true">+</span>
        </button>
      )}
      {bars.map((b, i) => {
        const p = places[i];
        const span = p.to - p.from;
        const flags = flagsOf(b);
        const who = b.kind === 'open' ? `OPEN, ${b.spots} to fill` : worker!.name;
        const about =
          b.kind === 'early'
            ? `${who}: ${EARLY_START_LABEL}, ${fmtRange(b.start, b.end)} (${hours((b.end - b.start) / 60000)} before ${b.name})`
            : `${who}: ${b.name}, ${fmtRange(b.start, b.end)}${flags.length ? ` (${flags.join(', ')})` : ''}`;
        return (
          <button
            key={b.key}
            className={['tl-bar', b.kind, p.side, b.calledOut && 'called-out', (b.doubleBooked || b.duringTimeOff) && 'problem', b.fromPrevDay && 'from-prev', b.toNextDay && 'to-next', over === b.key && 'drop-target'].filter(Boolean).join(' ')}
            style={{ left: pct(p.from), width: pct(span), ['--lane' as string]: p.lane }}
            title={about}
            aria-label={about + (b.fromPrevDay ? ', continued from the day before' : b.toNextDay ? ', continues the next day' : '')}
            onClick={() => onOpenShift(b.shiftId)}
            onDragOver={onDropWorker && ((e) => { e.preventDefault(); setOver(b.key); })}
            onDragLeave={onDropWorker && (() => setOver(null))}
            onDrop={
              onDropWorker &&
              ((e) => {
                e.preventDefault();
                setOver(null);
                const workerId = e.dataTransfer.getData('text/worker-id');
                if (workerId) onDropWorker(b.shiftId, workerId);
              })
            }
          >
            <span className="tl-fill" style={{ width: `${((b.endMinute - b.startMinute) / span) * 100}%`, background: b.kind === 'person' ? worker!.color : undefined }}>
              {p.side === 'inside' && label(b)}
            </span>
            {p.side !== 'inside' && <span className="tl-hours">{label(b)}</span>}
          </button>
        );
      })}
    </div>
  );
}

/** What a person earns from this week's shifts (admins only; the API sends pay only to them). */
function weekPay(shifts: Shift[], workerId: string, dates: string[]) {
  const pays = shifts.filter((s) => dates.includes(s.localDate)).flatMap((s) => s.assignments.filter((a) => a.workerId === workerId && a.pay?.cents != null).map((a) => a.pay!));
  return pays.length ? { cents: pays.reduce((n, p) => n + p.cents!, 0), premium: pays.some((p) => p.premiumHours > 0) } : null;
}

/** Weekly hours, pay and anything that needs attention. */
function PersonFacts({ row, pay }: { row: TimelineRow; pay: ReturnType<typeof weekPay> }) {
  const { worker } = row;
  return (
    <span className="tl-about">
      <span className="tl-facts">
        {hoursText(row.hours)}
        {worker.maxWeeklyHours > 0 && ` / ${worker.maxWeeklyHours}h max`}
        {pay && ` · ${formatMoney(pay.cents)}`}
      </span>
      {pay?.premium && <span className="badge warn" title="Includes overtime or holiday hours at time and a half">1.5×</span>}
      {row.overtime && <span className="badge danger">Overtime</span>}
      {row.overMax && <span className="badge warn">Over max</span>}
      {row.doubleBookings > 0 && <span className="badge danger">Double-booked</span>}
      {worksTimeOff(row) && <span className="badge danger">Works during time off</span>}
      {noShifts(row) && <span className="badge warn">No shifts</span>}
    </span>
  );
}
const worksTimeOff = (r: TimelineRow) => r.days.some((d) => d.shifts.some((c) => c.duringTimeOff));
const noShifts = (r: TimelineRow) => r.unscheduled && !r.days.every((d) => d.timeOff);
const PersonName = ({ worker }: { worker: TimelineRow['worker'] }) => (
  <>
    <span className="dot" style={{ background: worker.color }} aria-hidden="true" /> {worker.name}
    {!worker.active && <span className="muted"> (inactive)</span>}
  </>
);

/**
 * The week, a row per person. Each day is a 24-hour line, so shifts sit at their real hours and
 * nobody's covers anyone else's. The top row counts who is on site and shows gaps in red.
 * A day with no gaps and no open spots turns green.
 * Computers and tablets see the whole week; phones see the same thing one day at a time.
 */
export function WeekView({ weekStart, shifts, workers, coverage, overtimeWeeklyHours, onOpenShift, onGiveShift, onAddShift, onDropWorker }: Props) {
  const week = useMemo(
    () => weekTimeline(weekStart, shifts, workers, { tz: getTz(), weekStartsOn: getWeekStart(), overtimeWeeklyHours }),
    [weekStart, shifts, workers, overtimeWeeklyHours],
  );
  const cover = useMemo(() => (coverage ? coverageDays(coverage, weekStart, getTz()) : null), [coverage, weekStart]);
  /** Days with no gaps and no open spots: their column turns green. */
  const filled = week.dates.map((_, i) => !!cover && dayFilled(cover[i], week.open[i]));
  const filledClass = (i: number) => (filled[i] ? 'filled' : undefined);
  const [dayRef, dayWidth] = useWidth<HTMLTableCellElement>();
  const [phoneRef, phoneWidth] = useWidth<HTMLDivElement>();
  const today = todayLocal();
  const spots = [...new Map(week.open.flat().map((b) => [b.shiftId, b.spots])).values()].reduce((a, b) => a + b, 0);
  const flagged = week.rows.filter((r) => r.overtime || r.overMax || r.doubleBookings > 0 || worksTimeOff(r)).length;
  const pay = new Map(week.rows.map((r) => [r.worker.id, weekPay(shifts, r.worker.id, week.dates)]));
  const total = [...pay.values()].reduce((n, p) => n + (p?.cents ?? 0), 0);
  const giveTo = (r: TimelineRow, date: string) =>
    r.worker.active ? { label: `Give ${r.worker.name} a shift on ${localDay(date).toFormat('ccc LLL d')}`, onClick: (min: number) => onGiveShift(r.worker.id, date, min) } : undefined;

  return (
    <>
      <p className="muted tl-summary">
        {plural(week.rows.length, 'worker')} · {flagged ? `${flagged} flagged` : 'none flagged'} · {plural(week.rows.filter(noShifts).length, 'worker')} with no shifts · {plural(spots, 'open spot')}
        {total > 0 && ` · ${formatMoney(total)}`}. Overtime is over {overtimeWeeklyHours}h paid hours this week (Settings).
        <span className="tl-hint"> Click an empty spot in someone’s row to give them a shift, or drag a name onto a shift.</span>
      </p>

      <div className="tl-week">
        <table>
          <caption className="sr-only">Who works when, week of {localDay(weekStart).toFormat('LLL d')}</caption>
          <thead>
            <tr>
              <th scope="col">Worker</th>
              {week.dates.map((d, i) => (
                <th key={d} ref={i === 0 ? dayRef : undefined} scope="col" className={[d === today && 'today', filled[i] && 'filled'].filter(Boolean).join(' ') || undefined}>
                  {localDay(d).toFormat('ccc LLL d')}
                  {filled[i] && <span className="tl-filled" title="No gaps and no open spots">✓ Filled</span>}
                  {dstDayLabel(d) && <span className="dst">{dstDayLabel(d)}</span>}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            <tr className="tl-coverage">
              <th scope="row">
                On site
                <span className="tl-facts">24-hour coverage</span>
              </th>
              {week.dates.map((d, i) => (
                <td key={d} className={filledClass(i)}>{cover && <CoverageLine parts={cover[i]} width={dayWidth} />}</td>
              ))}
            </tr>
            {spots > 0 && (
              <tr className="tl-open">
                <th scope="row">
                  Open shifts
                  <span className="tl-facts">{spots} to fill</span>
                </th>
                {week.dates.map((d, i) => (
                  <td key={d} className={filledClass(i)}>
                    <DayLine bars={week.open[i]} width={dayWidth} onOpenShift={onOpenShift} onDropWorker={onDropWorker} />
                  </td>
                ))}
              </tr>
            )}
            {week.rows.map((r) => (
              <tr key={r.worker.id}>
                <th
                  scope="row"
                  draggable={r.worker.active}
                  onDragStart={(e) => {
                    e.dataTransfer.setData('text/worker-id', r.worker.id);
                    e.dataTransfer.effectAllowed = 'copy';
                  }}
                >
                  <PersonName worker={r.worker} />
                  <PersonFacts row={r} pay={pay.get(r.worker.id)!} />
                </th>
                {week.dates.map((d, i) => (
                  <td key={d} className={filledClass(i)}>
                    <DayLine bars={r.bars[i]} width={dayWidth} worker={r.worker} timeOff={r.days[i].timeOff} onOpenShift={onOpenShift} onDropWorker={onDropWorker} empty={giveTo(r, d)} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="tl-days">
        {week.dates.map((d, i) => {
          const on = week.rows.filter((r) => r.bars[i].length).sort((a, b) => a.bars[i][0].startMinute - b.bars[i][0].startMinute);
          return (
            <section key={d} className={`tl-day ${filled[i] ? 'filled' : ''}`} aria-label={localDay(d).toFormat('cccc LLL d')}>
              <h3>
                {localDay(d).toFormat('cccc LLL d')} {d === today && <span className="badge ok">Today</span>}{' '}
                {filled[i] && <span className="badge ok">✓ Filled</span>}{' '}
                {dstDayLabel(d) && <span className="badge warn">{dstDayLabel(d)}</span>}
              </h3>
              <div className="tl-person">
                <span className="tl-name">On site</span>
                <div ref={i === 0 ? phoneRef : undefined}>{cover && <CoverageLine parts={cover[i]} width={phoneWidth} />}</div>
              </div>
              {week.open[i].length > 0 && (
                <div className="tl-person tl-open">
                  <span className="tl-name">Open</span>
                  <DayLine bars={week.open[i]} width={phoneWidth} labelAll onOpenShift={onOpenShift} />
                </div>
              )}
              {on.map((r) => (
                <div key={r.worker.id} className="tl-person">
                  <span className="tl-name">{r.worker.name}</span>
                  <DayLine bars={r.bars[i]} width={phoneWidth} labelAll worker={r.worker} timeOff={r.days[i].timeOff} onOpenShift={onOpenShift} empty={giveTo(r, d)} />
                </div>
              ))}
              <button className="secondary small" onClick={() => onAddShift(d)} aria-label={`Add a shift on ${localDay(d).toFormat('cccc LLL d')}`}>
                + Add a shift
              </button>
            </section>
          );
        })}
        <details className="card tl-everyone">
          <summary>Everyone’s hours this week</summary>
          <ul>
            {week.rows.map((r) => (
              <li key={r.worker.id}>
                <strong><PersonName worker={r.worker} /></strong>
                <PersonFacts row={r} pay={pay.get(r.worker.id)!} />
              </li>
            ))}
          </ul>
        </details>
      </div>
    </>
  );
}
