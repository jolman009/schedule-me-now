import { useState } from 'react';
import { formatMoney, rowNames, type CardDensity, type DaySegment, type OverlapNote, type ShiftBlock } from '@shift/core';
import type { Shift } from '../types';
import { compactRange, fmtRange, inTz, localDay } from '../time';

interface Props {
  block: ShiftBlock<Shift>;
  /** The part of the block drawn in this day (overnight blocks show in two). */
  piece: DaySegment;
  density: CardDensity;
  /** Other blocks that partly overlap (phone list; the desktop grid shows them side by side). */
  notes?: OverlapNote[];
  /** Phone list: full names. */
  fullNames?: boolean;
  /** Sharing its column with another card: shorter wording. */
  narrow?: boolean;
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

/** "Mon 9:00 AM – 5:00 PM: Maria, James, 1 open" — for screen readers and tooltips. */
export function blockLabel(b: ShiftBlock<Shift>) {
  const who = b.rows.map((r) => (r.kind === 'person' ? `${r.name} (${r.job})` : `${r.spots} open (${r.job})`));
  return `${fmtRange(b.start, b.end)}: ${who.join(', ')}`;
}

/** Everyone working the same hours, one row each. Click a row for that shift's details. */
export function BlockCard({ block, piece, density, notes = [], fullNames, narrow, maxDetails = Infinity, style, onOpenShift, onAddPerson, onDropWorker }: Props) {
  const [over, setOver] = useState<string | null>(null);
  const names = rowNames(block.rows);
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
    ...notes.map((n) => `overlaps with ${n.names.length ? and(n.names) : 'an open shift'}, ${compactRange(n.start, n.end)}`),
    piece.continuesFromPrevDay && `↳ from ${localDay(block.shifts[0].localDate).toFormat('ccc')}`,
    piece.continuesToNextDay && 'continues →',
    block.shifts.some((s) => s.assignments.some((a) => a.status === 'CALLED_OUT')) && 'call-out',
  ].filter((d): d is string => !!d);
  const pay = piece.continuesFromPrevDay ? null : <BlockPay shifts={block.shifts} />;

  return (
    <div role="group" aria-label={blockLabel(block)} title={blockLabel(block)} className={`block-card ${density} ${over === 'card' ? 'drop-target' : ''}`} style={style} {...drop()}>
      {density === 'full' && (
        <div className="block-head">
          {narrow ? compactRange(block.start, block.end) : `${clock(block.start)}–${clock(block.end)}`} · {block.working} on
        </div>
      )}
      <div className="block-rows">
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
              {r.kind === 'person' && fullNames ? r.name : names[i]}
              {r.kind === 'open' && r.spots > 1 && ` ×${r.spots}`}
            </strong>
            {density !== 'line' && <span className="block-job">{r.job}</span>}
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
