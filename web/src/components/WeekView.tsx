import { EARLY_START_LABEL, cardDensity, defaultAddTarget, groupShiftBlocks, layoutLanes, lineColumns, overlapNotes, type ShiftBlock } from '@shift/core';
import type { Coverage, Shift } from '../types';
import { addDays, dstDayLabel, fmtRange, hours, localDay, splitByLocalDay, todayLocal } from '../time';
import { BlockCard } from './BlockCard';

interface Props {
  weekStart: string;
  shifts: Shift[];
  coverage?: Coverage;
  onOpenShift: (s: Shift) => void;
  onAddPerson: (b: ShiftBlock<Shift>) => void;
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

const activeAssignments = (s: Shift) => s.assignments.filter((a) => a.status === 'ASSIGNED');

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

export function WeekView({ weekStart, shifts, coverage, onOpenShift, onAddPerson, onDropWorker }: Props) {
  const days = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));
  const today = todayLocal();
  const early = earlyPieces(shifts);
  const gapPieces = (coverage?.gaps ?? []).flatMap((g) => splitByLocalDay(g.start, g.end).map((p) => ({ p, g })));

  const blocks = groupShiftBlocks(shifts);
  const notes = overlapNotes(blocks);
  const piecesOn = (d: string) =>
    blocks.flatMap((block) => splitByLocalDay(block.start, block.end).filter((p) => p.localDate === d).map((piece) => ({ block, piece })));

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
          // Everyone on the same hours shares a card; blocks that only partly overlap (and early
          // starts) sit side by side, so every one stays visible and clickable.
          const items = [
            ...piecesOn(d).map(({ block, piece }) => ({ kind: 'block' as const, block, piece, startMinute: piece.startMinute, endMinute: piece.endMinute })),
            ...early
              .filter((e) => e.piece.localDate === d)
              .map((e) => ({ kind: 'early' as const, ...e, startMinute: e.piece.startMinute, endMinute: e.piece.endMinute })),
          ];
          return (
            <div key={d} className="day-col" aria-label={`${dayName(d)} ${d}`}>
              {layoutLanes(items).map(({ item, lane, lanes }) => {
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
                const { block, piece } = item;
                const height = Math.max(y(piece.endMinute - piece.startMinute) - 2, 14);
                const spare = height - (46 + 24 * block.rows.length);
                return (
                  <BlockCard
                    key={`${block.key}-${piece.localDate}`}
                    block={block}
                    piece={piece}
                    density={cardDensity(height, block.rows.length)}
                    columns={lineColumns(height, block.rows.length)}
                    narrow={lanes > 1}
                    maxDetails={Math.floor(spare / 16)}
                    style={{ top: y(piece.startMinute), height, ...laneStyle(lane, lanes) }}
                    onOpenShift={onOpenShift}
                    onAddPerson={onAddPerson}
                    onDropWorker={onDropWorker && ((workerId, shiftId) => onDropWorker(shiftId ?? defaultAddTarget(block), workerId))}
                  />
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
              {piecesOn(d).map(({ block, piece }) => (
                <BlockCard key={block.key} block={block} piece={piece} density="full" notes={notes.get(block.key)} fullNames onOpenShift={onOpenShift} onAddPerson={onAddPerson} />
              ))}
            </section>
          );
        })}
      </div>
    </>
  );
}
