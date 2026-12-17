import { useState } from 'react';
import { EARLY_START_LABEL, DaySegment, formatMoney, layoutLanes } from '@shift/core';
import { DateTime } from 'luxon';
import type { Coverage, Shift } from '../types';
import { addDays, dstDayLabel, fmtRange, fmtTime, hours, inTz, localDay, splitByLocalDay, todayLocal } from '../time';

interface Props {
  weekStart: string;
  shifts: Shift[];
  coverage?: Coverage;
  onOpenShift: (s: Shift) => void;
  /** Supervisor only: drop a worker chip on a shift. */
  onDropWorker?: (shiftId: string, workerId: string) => void;
}

const HOUR_PX = 28;
const y = (min: number) => (min / 60) * HOUR_PX;

/** Horizontal position for a block in lane `lane` of `lanes` (3px padding each side, 2px between lanes). */
const laneStyle = (lane: number, lanes: number): React.CSSProperties =>
  lanes === 1
    ? {}
    : { left: `calc(3px + (100% - 6px) * ${lane} / ${lanes})`, width: `calc((100% - 6px) / ${lanes} - 2px)`, right: 'auto' };

export const activeAssignments = (s: Shift) => s.assignments.filter((a) => a.status === 'ASSIGNED');
export const isOpen = (s: Shift) => activeAssignments(s).length === 0;

function dayName(date: string) {
  return localDay(date).toFormat('ccc');
}

function earlyPieces(shifts: Shift[]) {
  return shifts.flatMap((s) =>
    activeAssignments(s)
      .filter((a) => a.actualStartUtc && new Date(a.actualStartUtc) < new Date(s.startUtc))
      .flatMap((a) =>
        splitByLocalDay(new Date(a.actualStartUtc!), new Date(s.startUtc)).map((p) => ({ piece: p, shift: s, assignment: a })),
      ),
  );
}

export function shiftAriaLabel(s: Shift, piece?: DaySegment) {
  const who = isOpen(s) ? 'OPEN — unfilled' : activeAssignments(s).map((a) => a.worker.name).join(', ');
  const cont = piece?.continuesFromPrevDay ? ', continued from previous day' : piece?.continuesToNextDay ? ', continues to next day' : '';
  return `${s.name}, ${fmtRange(new Date(s.startUtc), new Date(s.endUtc))}${cont}: ${who}`;
}

export function WeekView({ weekStart, shifts, coverage, onOpenShift, onDropWorker }: Props) {
  const [dragOver, setDragOver] = useState<string | null>(null);
  const days = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));
  const today = todayLocal();
  const early = earlyPieces(shifts);
  const gapPieces = (coverage?.gaps ?? []).flatMap((g) => splitByLocalDay(g.start, g.end).map((p) => ({ p, g })));

  const dropProps = (s: Shift) =>
    onDropWorker
      ? {
          onDragOver: (e: React.DragEvent) => {
            e.preventDefault();
            setDragOver(s.id);
          },
          onDragLeave: () => setDragOver(null),
          onDrop: (e: React.DragEvent) => {
            e.preventDefault();
            setDragOver(null);
            const workerId = e.dataTransfer.getData('text/worker-id');
            if (workerId) onDropWorker(s.id, workerId);
          },
        }
      : {};

  return (
    <>
      {/* Desktop/tablet: 24-hour grid. Overnight shifts render in BOTH day columns. */}
      <div className="week-grid" style={{ ['--hour' as string]: `${HOUR_PX}px` }}>
        <div className="day-head" aria-hidden="true" />
        {days.map((d) => (
          <div key={d} className={`day-head ${d === today ? 'today' : ''}`}>
            {localDay(d).toFormat('ccc LLL d')}
            {dstDayLabel(d) && <span className="dst">{dstDayLabel(d)}</span>}
          </div>
        ))}
        <div className="hours-col" aria-hidden="true">
          {Array.from({ length: 24 }, (_, h) => (
            <span key={h} style={{ top: y(h * 60) }}>
              {h === 0 ? '12a' : h < 12 ? `${h}a` : h === 12 ? '12p' : `${h - 12}p`}
            </span>
          ))}
        </div>
        {days.map((d) => {
          // Concurrent shifts (and early starts) share the column side by side instead of
          // being drawn on top of each other, so every one stays visible and clickable.
          const blocks = [
            ...shifts.flatMap((s) =>
              splitByLocalDay(new Date(s.startUtc), new Date(s.endUtc))
                .filter((p) => p.localDate === d)
                .map((p) => ({ kind: 'shift' as const, s, p, startMinute: p.startMinute, endMinute: p.endMinute })),
            ),
            ...early
              .filter((e) => e.piece.localDate === d)
              .map((e) => ({ kind: 'early' as const, ...e, startMinute: e.piece.startMinute, endMinute: e.piece.endMinute })),
          ];
          return (
            <div key={d} className="day-col" aria-label={`${dayName(d)} ${d}`}>
              {layoutLanes(blocks).map(({ item, lane, lanes }) => {
                if (item.kind === 'early') {
                  const { piece, shift, assignment } = item;
                  return (
                    <button
                      key={`early-${assignment.id}-${piece.localDate}`}
                      className="early-block"
                      style={{ top: y(piece.startMinute), height: Math.max(y(piece.endMinute - piece.startMinute) - 2, 14), ...laneStyle(lane, lanes) }}
                      onClick={() => onOpenShift(shift)}
                      title={`${assignment.worker.name}: ${EARLY_START_LABEL}`}
                      aria-label={`${assignment.worker.name} ${EARLY_START_LABEL}, ${hours(piece.realMinutes)} before ${shift.name}. Planned handoff overlap with the previous worker.`}
                    >
                      ⏰ {assignment.worker.name.split(' ')[0]} early start (pay/overtime review) · handoff overlap
                    </button>
                  );
                }
                const { s, p } = item;
                const assigned = activeAssignments(s);
                const open = assigned.length === 0;
                const bg = open ? undefined : assigned[0].worker.color;
                return (
                  <button
                    key={`${s.id}-${p.localDate}`}
                    className={`shift-block ${open ? 'open' : ''} ${dragOver === s.id ? 'drop-target' : ''}`}
                    style={{ top: y(p.startMinute), height: Math.max(y(p.endMinute - p.startMinute) - 2, 14), background: bg, ...laneStyle(lane, lanes) }}
                    onClick={() => onOpenShift(s)}
                    aria-label={shiftAriaLabel(s, p)}
                    title={lanes > 1 ? shiftAriaLabel(s, p) : undefined}
                    {...dropProps(s)}
                  >
                    {p.continuesFromPrevDay && <span className="cont">↳ from {dayName(s.localDate)} · </span>}
                    <strong>{open ? 'OPEN' : assigned.map((a) => a.worker.name.split(' ')[0]).join(', ')}</strong>
                    {s.name} · {inTz(s.startUtc).toFormat('h:mma')}–
                    {inTz(s.endUtc).toFormat('h:mma')}
                    {p.continuesToNextDay && <span className="cont"> · continues →</span>}
                    {s.assignments.some((a) => a.status === 'CALLED_OUT') && <span className="cont"> · call-out</span>}
                    {!p.continuesFromPrevDay && <ShiftPay shift={s} />}
                  </button>
                );
              })}
              {gapPieces
                .filter(({ p }) => p.localDate === d)
                .map(({ p, g }) => (
                  <div key={`gap-${g.start}-${d}`} className="gap-mark" style={{ top: y(p.startMinute), height: Math.max(y(p.endMinute - p.startMinute), 6) }}>
                    <span>GAP</span>
                  </div>
                ))}
            </div>
          );
        })}
      </div>

      {/* Phones: agenda list. Overnight shifts are listed under BOTH days. */}
      <div className="agenda">
        {days.map((d) => {
          const items = shifts.flatMap((s) =>
            splitByLocalDay(new Date(s.startUtc), new Date(s.endUtc))
              .filter((p) => p.localDate === d)
              .map((p) => ({ s, p })),
          );
          const dayGaps = gapPieces.filter(({ p }) => p.localDate === d);
          return (
            <section key={d} className="day" aria-label={d}>
              <h3>
                {localDay(d).toFormat('cccc LLL d')} {d === today && <span className="badge ok">Today</span>}{' '}
                {dstDayLabel(d) && <span className="badge warn">{dstDayLabel(d)}</span>}
              </h3>
              {dayGaps.map(({ g }) => (
                <div key={g.start} className="gap-alert" role="alert">
                  <span className="gap-word">GAP</span>
                  {fmtRange(g.start, g.end)}
                </div>
              ))}
              {early
                .filter((e) => e.piece.localDate === d)
                .map(({ assignment, shift }) => (
                  <div key={`ae-${assignment.id}`} className="item">
                    <button className="secondary" onClick={() => onOpenShift(shift)} style={{ borderColor: 'var(--early)' }}>
                      ⏰ {assignment.worker.name}: {fmtRange(new Date(assignment.actualStartUtc!), new Date(shift.startUtc))} —{' '}
                      <span className="badge early">{EARLY_START_LABEL}</span> (planned handoff overlap)
                    </button>
                  </div>
                ))}
              {items.map(({ s, p }) => {
                const assigned = activeAssignments(s);
                return (
                  <div key={`${s.id}-${d}`} className="item">
                    <button
                      className={isOpen(s) ? 'open' : ''}
                      style={{ background: isOpen(s) ? undefined : assigned[0].worker.color }}
                      onClick={() => onOpenShift(s)}
                      aria-label={shiftAriaLabel(s, p)}
                    >
                      <span className="agenda-time">
                        {fmtTime(s.startUtc)} – {fmtTime(s.endUtc)}
                        {p.continuesFromPrevDay && <span className="agenda-note"> from the day before</span>}
                        {p.continuesToNextDay && <span className="agenda-note"> next day</span>}
                      </span>
                      <strong className="agenda-who">{isOpen(s) ? 'OPEN — unfilled' : assigned.map((a) => a.worker.name).join(', ')}</strong>
                      <span className="agenda-shift">
                        {s.name}
                        {!p.continuesFromPrevDay && <ShiftPay shift={s} />}
                      </span>
                    </button>
                  </div>
                );
              })}
            </section>
          );
        })}
      </div>
    </>
  );
}

/** Earnings for everyone on the shift, e.g. "$172.00 · 1.5×" (admins only; the API sends it only to them). */
export function ShiftPay({ shift }: { shift: Shift }) {
  if (shift.payCents == null) return shift.missingWage ? <span className="pay muted"> · no wage set</span> : null;
  const premium = shift.assignments.some((a) => (a.pay?.premiumHours ?? 0) > 0);
  return (
    <span className="pay">
      {' '}· {formatMoney(shift.payCents)}
      {premium && <span className="badge warn" title="Includes overtime or holiday hours at time and a half"> 1.5×</span>}
      {shift.missingWage && <span className="muted"> + no wage</span>}
    </span>
  );
}
