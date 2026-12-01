import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { DateTime } from 'luxon';
import { addDays, localWallToUtc, weekStartMonday } from '@shift/core';
import { api, downloadUrl } from '../api';
import type { Coverage, Shift, Worker, ChainProblem } from '../types';
import { SITE_TZ, calendarWeekRange, currentMonday } from '../time';
import { WeekView } from '../components/WeekView';
import { MonthView, monthGridRange } from '../components/MonthView';
import { ShiftDialog } from '../components/ShiftDialog';
import { CoverageTimeline, EarlyStartList, GapAlerts, UnderstaffedAlerts } from '../components/Coverage';
import { errorText, useUi } from '../components/ui';

export function SchedulePage() {
  const [params, setParams] = useSearchParams();
  const view = params.get('view') === 'month' ? 'month' : 'week';
  const monday = weekStartMonday(params.get('week') ?? currentMonday(), SITE_TZ);
  const month = params.get('month') ?? DateTime.fromISO(monday, { zone: SITE_TZ }).startOf('month').toISODate()!;
  const [openShiftId, setOpenShiftId] = useState<string | null>(null);
  const { toast } = useUi();
  const qc = useQueryClient();

  // Draw the calendar days (Mon 12am → next Mon 12am). Measure coverage from Mon 12am through
  // NEXT Monday 8am, so every visible minute is checked AND a gap left by this week's Sunday
  // 8pm shift is shown in full (Sun 8pm → Mon 8am), not clipped at midnight.
  const drawRange = useMemo(() => {
    if (view === 'week') return calendarWeekRange(monday);
    const { start, end } = monthGridRange(month);
    return { from: localWallToUtc(start, 0).toISOString(), to: localWallToUtc(end, 0).toISOString() };
  }, [view, monday, month]);
  const shifts = useQuery({
    queryKey: ['shifts', drawRange.from, drawRange.to],
    queryFn: () => api<Shift[]>(`/shifts?${new URLSearchParams(drawRange)}`),
  });

  // Month view only measures the weeks that have a generated schedule, so an
  // unscheduled past/future week doesn't show up as one giant "gap".
  const scheduledWeeks = useMemo(
    () => [...new Set((shifts.data ?? []).map((s) => s.weekStart))].sort(),
    [shifts.data],
  );
  const measureRange = useMemo(() => {
    if (view === 'week') {
      return { from: drawRange.from, to: localWallToUtc(addDays(monday, 7), 8 * 60).toISOString() };
    }
    const { start, end } = monthGridRange(month);
    const inGrid = scheduledWeeks.filter((w) => w >= start && w < end);
    if (!inGrid.length) return null;
    const last = inGrid[inGrid.length - 1];
    // Start at the earliest real shift (or the grid start, whichever is later).
    const earliest = Math.min(...(shifts.data ?? []).map((s) => new Date(s.startUtc).getTime()));
    const from = Math.max(earliest, localWallToUtc(start, 0).getTime());
    return {
      from: new Date(from).toISOString(),
      to: localWallToUtc(addDays(last, 7), 8 * 60).toISOString(),
    };
  }, [view, monday, month, drawRange.from, scheduledWeeks, shifts.data]);

  const coverage = useQuery({
    queryKey: ['coverage', measureRange?.from, measureRange?.to],
    queryFn: () => api<Coverage>(`/coverage?${new URLSearchParams(measureRange!)}`),
    enabled: !!measureRange,
  });
  const exportRange = measureRange ?? drawRange;
  const workers = useQuery({ queryKey: ['workers'], queryFn: () => api<Worker[]>('/workers') });

  const go = (next: Record<string, string>) => setParams({ view, week: monday, ...next });
  const openShift = shifts.data?.find((s) => s.id === openShiftId) ?? null;
  const weekHasShifts = (shifts.data ?? []).some((s) => s.weekStart === monday);

  const generate = async () => {
    try {
      const r = await api<{ created: number; chain: { ok: boolean; problems: ChainProblem[] } }>(`/weeks/${monday}/generate`, { method: 'POST' });
      toast('success', `Created ${r.created} shifts from templates`);
      if (!r.chain.ok) r.chain.problems.filter((p) => (p.severity ?? 'error') === 'error').forEach((p) => toast('warning', `Templates: ${p.message}`));
      qc.invalidateQueries();
    } catch (e) {
      toast('error', errorText(e));
    }
  };

  const dropWorker = async (shiftId: string, workerId: string) => {
    try {
      const r = await api<{ warnings: { message: string }[] }>(`/shifts/${shiftId}/assignments`, { method: 'POST', json: { workerId } });
      toast('success', 'Worker assigned');
      r.warnings.forEach((w) => toast('warning', w.message));
      qc.invalidateQueries();
    } catch (e) {
      toast('error', errorText(e));
    }
  };

  const title =
    view === 'week'
      ? `Week of ${DateTime.fromISO(monday, { zone: SITE_TZ }).toFormat('LLL d, yyyy')}`
      : DateTime.fromISO(month).toFormat('LLLL yyyy');

  return (
    <>
      <div className="toolbar">
        <h1 style={{ margin: 0, marginRight: 'auto' }}>{title}</h1>
        <div className="segmented" role="group" aria-label="Calendar view">
          <button aria-pressed={view === 'week'} onClick={() => setParams({ view: 'week', week: monday })}>Week</button>
          <button aria-pressed={view === 'month'} onClick={() => setParams({ view: 'month', week: monday, month })}>Month</button>
        </div>
        {view === 'week' ? (
          <>
            <button className="secondary" onClick={() => go({ week: addDays(monday, -7) })} aria-label="Previous week">← Prev</button>
            <button className="secondary" onClick={() => go({ week: currentMonday() })}>This week</button>
            <button className="secondary" onClick={() => go({ week: addDays(monday, 7) })} aria-label="Next week">Next →</button>
          </>
        ) : (
          <>
            <button className="secondary" onClick={() => setParams({ view, month: DateTime.fromISO(month).minus({ months: 1 }).toISODate()! })} aria-label="Previous month">← Prev</button>
            <button className="secondary" onClick={() => setParams({ view, month: DateTime.fromISO(month).plus({ months: 1 }).toISODate()! })} aria-label="Next month">Next →</button>
          </>
        )}
      </div>

      {view === 'month' && !shifts.isLoading && (
        <p className="muted">
          {measureRange
            ? 'Coverage is measured for the weeks in this month that have a generated schedule.'
            : 'No weeks in this month have a schedule yet. Open a week and generate it from templates.'}
        </p>
      )}
      {coverage.data && measureRange && (
        <section aria-label="Coverage" style={{ marginBottom: 12 }}>
          <GapAlerts coverage={coverage.data} />
          <UnderstaffedAlerts coverage={coverage.data} />
          <CoverageTimeline coverage={coverage.data} />
        </section>
      )}

      <div className="toolbar">
        {view === 'week' && !weekHasShifts && !shifts.isLoading && (
          <button onClick={generate}>Generate this week from templates</button>
        )}
        <a className="btn secondary" href={downloadUrl('/reports/export/pdf', exportRange)}>Export PDF</a>
        <a className="btn secondary" href={downloadUrl('/reports/export/csv', exportRange)}>Export CSV</a>
        <a className="btn secondary" href={downloadUrl('/reports/export/ics', exportRange)}>Export ICS</a>
      </div>

      {shifts.isLoading && <p>Loading schedule…</p>}
      {shifts.error && <p className="issue error">{errorText(shifts.error)}</p>}

      {view === 'week' ? (
        <div className="week-layout">
          <aside className="worker-palette card" aria-label="Workers">
            <h2 style={{ marginTop: 0 }}>Workers</h2>
            <p className="muted" style={{ fontSize: '0.85rem' }}>
              Drag a worker onto a shift, or click a shift to choose from a list of available workers.
            </p>
            <div className="chips">
              {(workers.data ?? []).filter((w) => w.active).map((w) => (
                <div
                  key={w.id}
                  className="worker-chip"
                  draggable
                  onDragStart={(e) => {
                    e.dataTransfer.setData('text/worker-id', w.id);
                    e.dataTransfer.effectAllowed = 'copy';
                  }}
                  style={{ background: w.color }}
                >
                  {w.name}
                </div>
              ))}
            </div>
          </aside>
          <div style={{ minWidth: 0 }}>
            <WeekView monday={monday} shifts={shifts.data ?? []} coverage={measureRange ? coverage.data : undefined} onOpenShift={(s) => setOpenShiftId(s.id)} onDropWorker={dropWorker} />
          </div>
        </div>
      ) : (
        <MonthView
          month={month}
          shifts={shifts.data ?? []}
          coverage={measureRange ? coverage.data : undefined}
          onOpenShift={(s) => setOpenShiftId(s.id)}
          onOpenWeek={(m) => setParams({ view: 'week', week: m })}
        />
      )}

      {coverage.data && measureRange && <EarlyStartList coverage={coverage.data} />}

      {openShift && <ShiftDialog shift={openShift} allShifts={shifts.data ?? []} onClose={() => setOpenShiftId(null)} />}
    </>
  );
}
