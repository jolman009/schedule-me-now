import { useMemo, useState } from 'react';
import { groupShiftBlocks } from '@shift/core';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { DateTime } from 'luxon';

import { api } from '../api';
import type { Coverage, Shift, Worker, ChainProblem, RulesConfig } from '../types';
import { addDays, calendarWeekRange, currentWeekStart, localDay, localWallToUtc, todayLocal, weekStartOf } from '../time';
import { WeekView } from '../components/WeekView';
import { MonthView, monthGridRange } from '../components/MonthView';
import { ShiftDialog } from '../components/ShiftDialog';
import { AddPersonDialog } from '../components/AddPersonDialog';
import { AddShiftDialog } from '../components/AddShiftDialog';
import { FillDialog } from '../components/FillDialog';
import { CoverageTimeline, EarlyStartList, GapAlerts, UnderstaffedAlerts } from '../components/Coverage';
import { ExportMenu, errorText, useUi } from '../components/ui';

/** The day's shifts a worker isn't on (or called out of), ones that need people first. */
function joinable(shifts: Shift[], { workerId, date }: { workerId: string; date: string }) {
  const full = (s: Shift) => s.assignments.filter((a) => a.status === 'ASSIGNED').length >= s.headcount;
  return shifts.filter((s) => s.localDate === date && !s.assignments.some((a) => a.workerId === workerId)).sort((a, b) => Number(full(a)) - Number(full(b)));
}

export function SchedulePage() {
  const [params, setParams] = useSearchParams();
  // Old links to the People view open the week, which now has a row per person.
  const view: 'week' | 'month' = params.get('view') === 'month' ? 'month' : 'week';
  const weekly = view === 'week';
  const weekStart = weekStartOf(params.get('week') ?? currentWeekStart());
  const month = params.get('month') ?? localDay(weekStart).startOf('month').toISODate()!;
  const [openShiftId, setOpenShiftId] = useState<string | null>(null);
  /** The day a new shift is being added to. */
  const [adding, setAdding] = useState<string | null>(null);
  const [giving, setGiving] = useState<{ workerId: string; date: string; start: number } | null>(null);
  const [filling, setFilling] = useState(false);
  /** Key of the block of time a person is being added to (looked up each time, so its counts stay current). */
  const [addTo, setAddTo] = useState<string | null>(null);
  const { toast } = useUi();
  const qc = useQueryClient();

  // Draw the calendar days (first day 12am → same day next week 12am). Measure coverage
  // through 8am on the first day of NEXT week, so every visible minute is checked AND a gap
  // left by the last day's overnight shift is shown in full, not clipped at midnight.
  const drawRange = useMemo(() => {
    if (weekly) return calendarWeekRange(weekStart);
    const { start, end } = monthGridRange(month);
    return { from: localWallToUtc(start, 0).toISOString(), to: localWallToUtc(end, 0).toISOString() };
  }, [weekly, weekStart, month]);
  const shifts = useQuery({
    queryKey: ['shifts', drawRange.from, drawRange.to],
    queryFn: () => api<Shift[]>(`/shifts?${new URLSearchParams(drawRange)}`),
  });

  // Month view only measures the weeks that have a generated schedule, so an
  // unscheduled past/future week doesn't show up as one giant "gap".
  const scheduledWeeks = useMemo(
    () => [...new Set((shifts.data ?? []).map((s) => weekStartOf(s.localDate)))].sort(),
    [shifts.data],
  );
  const measureRange = useMemo(() => {
    if (weekly) {
      return { from: drawRange.from, to: localWallToUtc(addDays(weekStart, 7), 8 * 60).toISOString() };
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
  }, [weekly, weekStart, month, drawRange.from, scheduledWeeks, shifts.data]);

  const coverage = useQuery({
    queryKey: ['coverage', measureRange?.from, measureRange?.to],
    queryFn: () => api<Coverage>(`/coverage?${new URLSearchParams(measureRange!)}`),
    enabled: !!measureRange,
  });
  const exportRange = measureRange ?? drawRange;
  const workers = useQuery({ queryKey: ['workers'], queryFn: () => api<Worker[]>('/workers') });
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => api<RulesConfig>('/admin/settings'), enabled: weekly });

  /** What "Fill open shifts" covers: the week shown, or the calendar month (not the whole grid). */
  const fillRange = useMemo(() => {
    if (weekly) return { from: localWallToUtc(weekStart, 0).toISOString(), to: localWallToUtc(addDays(weekStart, 7), 0).toISOString() };
    const next = DateTime.fromISO(month).plus({ months: 1 }).toISODate()!;
    return { from: localWallToUtc(month, 0).toISOString(), to: localWallToUtc(next, 0).toISOString() };
  }, [weekly, weekStart, month]);

  const go = (next: Record<string, string>) => setParams({ view, week: weekStart, ...next });
  const addBlock = addTo ? groupShiftBlocks(shifts.data ?? []).find((b) => b.key === addTo) : undefined;
  const givingTo = giving ? workers.data?.find((w) => w.id === giving.workerId) : undefined;
  const openShift = shifts.data?.find((s) => s.id === openShiftId) ?? null;
  const weekHasShifts = (shifts.data ?? []).some((s) => weekStartOf(s.localDate) === weekStart);

  const generate = async () => {
    try {
      const r = await api<{ created: number; chain: { ok: boolean; problems: ChainProblem[] } }>(`/weeks/${weekStart}/generate`, { method: 'POST' });
      toast('success', r.created ? `Created ${r.created} shifts from templates` : 'Every template shift is already on this week');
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
    weekly
      ? `Week of ${localDay(weekStart).toFormat('LLL d, yyyy')}`
      : DateTime.fromISO(month).toFormat('LLLL yyyy');

  return (
    <>
      <div className="toolbar schedule-head">
        <h1 style={{ margin: 0, marginRight: 'auto' }}>{title}</h1>
        <div className="segmented" role="group" aria-label="Calendar view">
          <button aria-pressed={view === 'week'} onClick={() => setParams({ view: 'week', week: weekStart })}>Week</button>
          <button aria-pressed={view === 'month'} onClick={() => setParams({ view: 'month', week: weekStart, month })}>Month</button>
        </div>
        {weekly ? (
          <PeriodNav
            label="week"
            onPrev={() => go({ week: addDays(weekStart, -7) })}
            onNext={() => go({ week: addDays(weekStart, 7) })}
            onToday={() => go({ week: currentWeekStart() })}
            isCurrent={weekStart === currentWeekStart()}
          />
        ) : (
          <PeriodNav
            label="month"
            onPrev={() => setParams({ view, month: DateTime.fromISO(month).minus({ months: 1 }).toISODate()! })}
            onNext={() => setParams({ view, month: DateTime.fromISO(month).plus({ months: 1 }).toISODate()! })}
            onToday={() => setParams({ view, month: localDay(todayLocal()).startOf('month').toISODate()! })}
            isCurrent={month === localDay(todayLocal()).startOf('month').toISODate()}
          />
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

      <div className="toolbar schedule-actions">
        {weekly && !shifts.isLoading && (
          // Generating skips shifts that already exist, so on a partly filled week it
          // only adds the missing days (e.g. a day before the week start changed).
          <button className={weekHasShifts ? 'secondary generate-btn' : 'generate-btn'} onClick={generate}>
            {weekHasShifts ? 'Fill in missing shifts from templates' : 'Generate this week from templates'}
          </button>
        )}
        <button className="secondary" onClick={() => setFilling(true)}>
          Fill open shifts
        </button>
        <button
          className="secondary"
          onClick={() => setAdding(weekly && (todayLocal() < weekStart || todayLocal() >= addDays(weekStart, 7)) ? weekStart : todayLocal())}
        >
          Add a shift
        </button>
        <ExportMenu
          options={[
            { label: 'PDF', hint: 'to print or share', path: '/reports/export/pdf', params: exportRange },
            { label: 'Spreadsheet (CSV)', hint: 'Excel, Google Sheets', path: '/reports/export/csv', params: exportRange },
            { label: 'Calendar file (ICS)', hint: 'Google, Apple, Outlook calendars', path: '/reports/export/ics', params: exportRange },
          ]}
        />
      </div>

      {shifts.isLoading && <p>Loading schedule…</p>}
      {shifts.error && <p className="issue error">{errorText(shifts.error)}</p>}

      {view === 'week' ? (
        <WeekView
          weekStart={weekStart}
          shifts={shifts.data ?? []}
          workers={workers.data ?? []}
          coverage={measureRange ? coverage.data : undefined}
          overtimeWeeklyHours={settings.data?.overtimeWeeklyHours ?? 40}
          onOpenShift={setOpenShiftId}
          onGiveShift={(workerId, date, start) => setGiving({ workerId, date, start })}
          onAddShift={(date) => setAdding(date)}
          onDropWorker={dropWorker}
        />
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

      {filling && (
        <FillDialog
          from={fillRange.from}
          to={fillRange.to}
          period={weekly ? `week of ${localDay(weekStart).toFormat('LLL d')}` : DateTime.fromISO(month).toFormat('LLLL yyyy')}
          onClose={() => setFilling(false)}
        />
      )}
      {adding && (
        <AddShiftDialog
          defaultDate={adding}
          onClose={() => setAdding(null)}
          onCreated={(s) => {
            setAdding(null);
            // Jump to the week the shift is in, then open it so workers can be added.
            setParams({ view: 'week', week: weekStartOf(s.localDate) });
            setOpenShiftId(s.id);
          }}
        />
      )}
      {giving && givingTo && (
        <AddShiftDialog
          key={`${giving.workerId}-${giving.date}`}
          defaultDate={giving.date}
          defaultStart={giving.start}
          give={{ worker: givingTo, shifts: joinable(shifts.data ?? [], giving) }}
          onClose={() => setGiving(null)}
        />
      )}
      {openShift && (
        <ShiftDialog
          shift={openShift}
          allShifts={shifts.data ?? []}
          onClose={() => setOpenShiftId(null)}
          onAddPerson={(s) => {
            setOpenShiftId(null);
            setAddTo(groupShiftBlocks(shifts.data ?? []).find((b) => b.shifts.some((x) => x.id === s.id))?.key ?? null);
          }}
        />
      )}
      {addBlock && <AddPersonDialog block={addBlock} onClose={() => setAddTo(null)} />}
    </>
  );
}

/** ‹ This week › — one compact group for moving between weeks (or months). */
function PeriodNav({ label, onPrev, onNext, onToday, isCurrent }: {
  label: 'week' | 'month';
  onPrev: () => void;
  onNext: () => void;
  onToday: () => void;
  isCurrent: boolean;
}) {
  return (
    <div className="period-nav" role="group" aria-label={`Change ${label}`}>
      <button className="secondary" onClick={onPrev} aria-label={`Previous ${label}`}>
        <svg aria-hidden="true" width="18" height="18" viewBox="0 0 18 18"><path d="M11 3L5 9l6 6" stroke="currentColor" strokeWidth="2.2" fill="none" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </button>
      <button className="secondary" onClick={onToday} aria-pressed={isCurrent} title={isCurrent ? `Showing this ${label}` : `Go to this ${label}`}>
        This {label}
      </button>
      <button className="secondary" onClick={onNext} aria-label={`Next ${label}`}>
        <svg aria-hidden="true" width="18" height="18" viewBox="0 0 18 18"><path d="M7 3l6 6-6 6" stroke="currentColor" strokeWidth="2.2" fill="none" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </button>
    </div>
  );
}
