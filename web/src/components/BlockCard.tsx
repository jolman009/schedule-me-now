import { useState } from 'react';
import { formatMoney, rowNames, type BlockRow, type CardDensity, type DaySegment, type OverlapNote, type ShiftBlock } from '@shift/core';
import type { Shift } from '../types';
import { compactRange, fmtRange, inTz } from '../time';

interface Props {
  block: ShiftBlock<Shift>;
  /** Everyone on screen, so people who share a first name get their full one. */
  everyone: BlockRow[];
  /** The part of the block drawn in this day (overnight blocks show in two). */
  piece: DaySegment;
  density: CardDensity;
  /** Other blocks that partly overlap (phone list; the desktop grid layers them). */
  notes?: OverlapNote[];
  /** Phone list: full names. */
  fullNames?: boolean;
  /** Sharing its width with another card: names and hours only. */
  narrow?: boolean;
  /** Side-by-side columns for a `line` card. */
  columns?: number;
  /** Lines of extra detail (pay, "continues") there's room for. */
  maxDetails?: number;
  style?: React.CSSProperties;
  onOpenShift: (s: Shift) => void;
  onAddPerson: (b: ShiftBlock<Shift>) => void;
  /** Drop a worker on a row's shift; with no shift id, on the card itself. */
  onDropWorker?: (workerId: string, shiftId?: string) => void;
}

const clock = (ms: number) => inTz(ms).toFormat('h:mma').toLowerCase().replace('m', '');
const and = (names: string[]) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);

/** The local day a block starts on. */
export const blockDay = (b: ShiftBlock<Shift>) => inTz(b.start).toISODate()!;
const hasCallout = (b: ShiftBlock<Shift>) => b.shifts.some((s) => s.assignments.some((a) => a.status === 'CALLED_OUT'));

/** "Mon 9:00 AM – 5:00 PM: Maria (Cashier), 1 open (Stocker)" — for screen readers and tooltips. */
export function blockLabel(b: ShiftBlock<Shift>) {
  const who = b.rows.map((r) => (r.kind === 'person' ? `${r.name} (${r.job})` : `${r.spots} open (${r.job})`));
  return `${fmtRange(b.start, b.end)}: ${who.join(', ')}${hasCallout(b) ? ', call-out' : ''}`;
}

/** Everyone working the same hours, one row each. Click a row for that shift's details. */
export function BlockCard({ block, everyone, piece, density, notes = [], fullNames, narrow, columns, maxDetails = Infinity, style, onOpenShift, onAddPerson, onDropWorker }: Props) {
  const [over, setOver] = useState<string | null>(null);
  const names = rowNames(block.rows, everyone, narrow);
  // Swapped in by CSS where the column is too slim for a full name.
  const briefNames = rowNames(block.rows, everyone, true);
  const shiftOf = (id: string) => block.shifts.find((s) => s.id === id)!;

  /** Drop target for a row (that shift) or, with no id, the rest of the card. */
  const drop = (shiftId?: string) =>
    onDropWorker && {
      onDragOver: (e: React.DragEvent) => {
        e.preventDefault();
        e.stopPropagation();
        setOver(shiftId ?? 'card');
      },
      onDragLeave: () => setOver(null),
      onDrop: (e: React.DragEvent) => {
        e.preventDefault();
        e.stopPropagation();
        setOver(null);
        const workerId = e.dataTransfer.getData('text/worker-id');
        if (workerId) onDropWorker(workerId, shiftId);
      },
    };

  const details = [
    hasCallout(block) && 'call-out',
    ...notes.map((n) => `overlaps with ${n.names.length ? and(n.names) : 'an open shift'}, ${compactRange(n.start, n.end)}`),
    piece.continuesFromPrevDay && `↳ from ${inTz(block.start).toFormat('ccc')}`,
    piece.continuesToNextDay && 'continues →',
  ].filter((d): d is string => !!d);
  const pay = piece.continuesFromPrevDay ? null : <BlockPay shifts={block.shifts} />;

  const label = blockLabel(block) + (piece.continuesFromPrevDay ? ', continued from the day before' : piece.continuesToNextDay ? ', continues the next day' : '');

  return (
    <div role="group" aria-label={label} title={label} className={`block-card ${density} ${narrow ? 'narrow' : ''} ${block.working === 0 ? 'unfilled' : ''} ${over === 'card' ? 'drop-target' : ''}`} style={style} {...drop()}>
      {(density === 'full' || density === 'compact') && (
        <div className="block-head">
          {narrow ? compactRange(block.start, block.end) : `${clock(block.start)}–${clock(block.end)} · ${block.working} on`}
        </div>
      )}
      <div className="block-rows" style={density === 'line' && columns ? { gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` } : undefined}>
        {block.rows.map((r, i) => (
          <button
            key={r.key}
            className={`block-row ${r.kind === 'open' ? 'open' : ''} ${over === r.shiftId ? 'drop-target' : ''}`}
            style={r.kind === 'person' ? { background: r.color } : undefined}
            onClick={() => onOpenShift(shiftOf(r.shiftId))}
            aria-label={`${r.kind === 'person' ? r.name : `OPEN, ${r.spots} to fill`}, ${r.job}, ${fmtRange(block.start, block.end)}`}
            {...drop(r.shiftId)}
          >
            <strong>
              {r.kind === 'person' && fullNames ? (
                r.name
              ) : names[i] === briefNames[i] ? (
                names[i]
              ) : (
                <>
                  <span className="name-long">{names[i]}</span>
                  <span className="name-brief">{briefNames[i]}</span>
                </>
              )}
              {r.kind === 'open' && r.spots > 1 && ` ×${r.spots}`}
            </strong>
            {!narrow && density === 'names' && <span className="block-hours">{compactRange(block.start, block.end)}</span>}
            {!narrow && density !== 'line' && <span className="block-job">{r.job}</span>}
          </button>
        ))}
      </div>
      {density === 'full' && (
        <>
          <button className="block-add" onClick={() => onAddPerson(block)} aria-label={`Add a person, ${fmtRange(block.start, block.end)}`}>
            {narrow ? '+ Add' : '+ Add person'}
          </button>
          {details.slice(0, maxDetails).map((d) => (
            <div key={d} className="block-detail">{d}</div>
          ))}
          {details.length < maxDetails && pay}
        </>
      )}
    </div>
  );
}

/** Earnings for everyone on the card, e.g. "$172.00 · 1.5×" (admins only; the API sends it only to them). */
function BlockPay({ shifts }: { shifts: Shift[] }) {
  const paid = shifts.filter((s) => s.payCents != null);
  const missing = shifts.some((s) => s.missingWage);
  if (!paid.length) return missing ? <div className="block-detail">no wage set</div> : null;
  const premium = shifts.some((s) => s.assignments.some((a) => (a.pay?.premiumHours ?? 0) > 0));
  return (
    <div className="block-detail">
      {formatMoney(paid.reduce((sum, s) => sum + s.payCents!, 0))}
      {premium && <span className="badge warn" title="Includes overtime or holiday hours at time and a half">1.5×</span>}
      {missing && ' + no wage'}
    </div>
  );
}
