import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { COVERAGE_PRESETS, WEEKDAY_NAMES, formatHHMM, parseHHMM } from '@shift/core';
import type { CoverageHours } from '@shift/core';
import { api } from '../api';
import type { ChainProblem, Position, Template } from '../types';
import { getWeekStart, hours, weekdayOrder } from '../time';
import { errorText, useUi } from '../components/ui';
import { WeekStartSelect } from '../components/WeekStartSelect';
import { useAuth } from '../auth';

interface Res {
  templates: Template[];
  coverageHours: CoverageHours;
  positions: Position[];
  chain: { ok: boolean; problems: ChainProblem[] };
}

const DAYS = [1, 2, 3, 4, 5, 6, 7];
const short = (d: number) => WEEKDAY_NAMES[d].slice(0, 3);

const endLabel = (t: Template) => {
  const end = parseHHMM(t.startTime) + t.durationMinutes;
  const day = Math.floor(end / 1440);
  const label = formatHHMM(end % 1440);
  return day ? `${short(((t.dayOfWeek - 1 + day) % 7) + 1)} ${label}` : label === '00:00' ? '24:00' : label;
};

/** One row per weekday in the hours editor. */
type DayRow = { open: boolean; startTime: string; endTime: string };

const toRows = (h: CoverageHours): Record<number, DayRow> =>
  Object.fromEntries(
    DAYS.map((d) => {
      const w = h.mode === 'custom' ? h.windows.find((x) => x.dayOfWeek === d) : undefined;
      // "24:00" can't be typed into a time input; 00:00 as a closing time means the same thing (midnight).
      return [d, w ? { open: true, startTime: w.startTime, endTime: w.endTime === '24:00' ? '00:00' : w.endTime } : { open: false, startTime: '09:00', endTime: '17:00' }];
    }),
  );

function CoverageHoursCard({ value, onSave }: { value: CoverageHours; onSave: (h: CoverageHours) => void }) {
  const [mode, setMode] = useState<CoverageHours['mode']>(value.mode);
  const [rows, setRows] = useState(() => toRows(value));
  // Re-sync when the server's saved value changes (e.g. after saving).
  useEffect(() => {
    setMode(value.mode);
    setRows(toRows(value));
  }, [value]);

  const current: CoverageHours =
    mode === '24/7'
      ? { mode }
      : { mode, windows: DAYS.filter((d) => rows[d].open).map((d) => ({ dayOfWeek: d, startTime: rows[d].startTime, endTime: rows[d].endTime })) };
  const dirty = JSON.stringify(current) !== JSON.stringify(value.mode === '24/7' ? value : { ...value, windows: value.windows.map((w) => ({ ...w, endTime: w.endTime === '24:00' ? '00:00' : w.endTime })) });
  const set = (d: number, patch: Partial<DayRow>) => setRows({ ...rows, [d]: { ...rows[d], ...patch } });

  return (
    <section className="card" aria-labelledby="hours-h" style={{ marginBottom: 16 }}>
      <h2 id="hours-h" style={{ marginTop: 0 }}>Coverage hours</h2>
      <p className="muted" style={{ marginTop: 0 }}>
        When someone must be on site. Only these hours count toward coverage: nobody on site while you're closed is not a GAP.
      </p>
      <div className="row" style={{ marginBottom: 10 }}>
        <div className="segmented" role="group" aria-label="Coverage hours mode">
          <button aria-pressed={mode === '24/7'} onClick={() => setMode('24/7')}>Open 24/7</button>
          <button aria-pressed={mode === 'custom'} onClick={() => setMode('custom')}>Set hours</button>
        </div>
        {COVERAGE_PRESETS.filter((p) => p.hours.mode === 'custom').map((p) => (
          <button key={p.id} className="secondary" onClick={() => { setMode('custom'); setRows(toRows(p.hours)); }}>
            {p.label}
          </button>
        ))}
      </div>
      {mode === 'custom' && (
        <div className="hours-grid">
          {weekdayOrder().map((d) => (
            <div key={d} style={{ display: 'contents' }}>
              <label style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
                <input type="checkbox" checked={rows[d].open} onChange={(e) => set(d, { open: e.target.checked })} />
                {WEEKDAY_NAMES[d]}
              </label>
              {rows[d].open ? (
                <>
                  <span>
                    <label className="sr-only" htmlFor={`open-${d}`}>{WEEKDAY_NAMES[d]} opens</label>
                    <input id={`open-${d}`} type="time" value={rows[d].startTime} onChange={(e) => set(d, { startTime: e.target.value })} />
                  </span>
                  <span>
                    {'– '}
                    <label className="sr-only" htmlFor={`close-${d}`}>{WEEKDAY_NAMES[d]} closes</label>
                    <input id={`close-${d}`} type="time" value={rows[d].endTime} onChange={(e) => set(d, { endTime: e.target.value })} />
                    {parseHHMM(rows[d].endTime) <= parseHHMM(rows[d].startTime) && <span className="muted"> (next day)</span>}
                  </span>
                </>
              ) : (
                <span className="muted" style={{ gridColumn: 'span 2' }}>Closed</span>
              )}
            </div>
          ))}
        </div>
      )}
      <div className="row" style={{ marginTop: 10 }}>
        <button disabled={!dirty} onClick={() => onSave(current)}>Save coverage hours</button>
        {dirty && <span className="muted">Unsaved changes</span>}
      </div>
    </section>
  );
}

function PositionsCard({ positions, onAdd, onUpdate }: { positions: Position[]; onAdd: (p: { name: string; color: string }) => void; onUpdate: (id: string, p: Partial<Position>) => void }) {
  const [name, setName] = useState('');
  const [color, setColor] = useState('#fde68a');
  return (
    <section className="card" aria-labelledby="pos-h" style={{ marginTop: 16 }}>
      <h2 id="pos-h" style={{ marginTop: 0 }}>Positions</h2>
      <p className="muted" style={{ marginTop: 0 }}>Optional roles such as Cashier or Cook. Give a template a position to show who each shift is for.</p>
      {positions.length > 0 && (
        <ul style={{ paddingLeft: 0, listStyle: 'none' }}>
          {positions.map((p) => (
            <li key={p.id} className="row" style={{ marginBottom: 4, opacity: p.active ? 1 : 0.6 }}>
              <label className="sr-only" htmlFor={`pc-${p.id}`}>Color for {p.name}</label>
              <input id={`pc-${p.id}`} type="color" defaultValue={p.color} onBlur={(e) => e.target.value !== p.color && onUpdate(p.id, { color: e.target.value })} style={{ width: 40, minHeight: 0, padding: 0 }} />
              <span>{p.name}</span>
              <label style={{ display: 'inline-flex', gap: 4, alignItems: 'center' }} className="muted">
                <input type="checkbox" checked={p.active} onChange={(e) => onUpdate(p.id, { active: e.target.checked })} style={{ minHeight: 0 }} /> active
              </label>
            </li>
          ))}
        </ul>
      )}
      <div className="row">
        <label className="sr-only" htmlFor="pn">Position name</label>
        <input id="pn" placeholder="e.g. Cashier" value={name} onChange={(e) => setName(e.target.value)} />
        <label className="sr-only" htmlFor="pcol">Color</label>
        <input id="pcol" type="color" value={color} onChange={(e) => setColor(e.target.value)} style={{ width: 44, minHeight: 0, padding: 0 }} />
        <button disabled={!name.trim()} onClick={() => { onAdd({ name: name.trim(), color }); setName(''); }}>Add position</button>
      </div>
    </section>
  );
}

const emptyDraft = { name: '', days: [] as number[], startTime: '09:00', durationMinutes: 480, earlyStartAllowed: false, positionId: '' as string, headcount: 1, breakMinutes: 0 };

/** Position of an ISO weekday in the business's week (0 = first day). */
const dayIndex = (isoDay: number) => (isoDay - getWeekStart() + 7) % 7;

/**
 * Which day the business's week starts on (Sunday by default). Same setting as on the
 * Rules page; it orders the days here and is the first column of the schedule.
 */
function WeekStartPicker() {
  const { user, refreshMe } = useAuth();
  const qc = useQueryClient();
  const { toast } = useUi();
  const [saving, setSaving] = useState(false);
  const change = async (weekStartsOn: number) => {
    setSaving(true);
    try {
      await api('/admin/business', { method: 'PUT', json: { weekStartsOn } });
      await refreshMe(); // the week start is used everywhere in the app
      await qc.invalidateQueries();
      toast('success', `Weeks now start on ${WEEKDAY_NAMES[weekStartsOn]}`);
    } catch (e) {
      toast('error', errorText(e));
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="row" style={{ marginBottom: 12 }}>
      <label htmlFor="tpl-week" style={{ fontWeight: 600 }}>Week starts on</label>
      <span style={{ width: 160 }}>
        <WeekStartSelect id="tpl-week" value={user?.weekStartsOn ?? getWeekStart()} onChange={(d) => !saving && change(d)} />
      </span>
      <span className="muted" style={{ fontSize: '0.9rem' }}>Existing shifts stay where they are.</span>
    </div>
  );
}

export function TemplatesPage() {
  const q = useQuery({ queryKey: ['templates'], queryFn: () => api<Res>('/templates') });
  const qc = useQueryClient();
  const { toast } = useUi();
  const [draft, setDraft] = useState(() => ({ ...emptyDraft, days: [getWeekStart()] }));

  const call = async (path: string, method: string, json: unknown, okMessage: (r: Res) => string, alwaysOk = false) => {
    try {
      const r = await api<Res>(path, { method, json });
      qc.setQueryData(['templates'], r);
      // Coverage and schedules depend on templates and hours.
      qc.invalidateQueries({ queryKey: ['coverage'] });
      toast(r.chain.ok || alwaysOk ? 'success' : 'warning', okMessage(r));
      return true;
    } catch (e) {
      toast('error', errorText(e));
      return false;
    }
  };
  const templateMsg = (r: Res) => (r.chain.ok ? 'Template saved: open hours are covered' : 'Saved, but some open hours are not covered');
  const save = (id: string | null, body: Partial<Template> | typeof draft) =>
    call(id ? `/templates/${id}` : '/templates', id ? 'PUT' : 'POST', body, templateMsg);

  const data = q.data;
  const errors = data?.chain.problems.filter((p) => (p.severity ?? 'error') === 'error') ?? [];
  const warnings = data?.chain.problems.filter((p) => p.severity === 'warning') ?? [];
  const is247 = data?.coverageHours.mode !== 'custom';
  const positions = data?.positions ?? [];
  const positionName = (id: string | null) => positions.find((p) => p.id === id);

  return (
    <>
      <h1>Shift templates</h1>
      <p className="muted">
        Templates define each week's shifts. A shift belongs to the day it starts on. Durations are wall-clock: a 12h shift from 8pm always ends at 8am,
        even on daylight-saving nights (real time: 11h or 13h). Changes apply when you generate new weeks.
      </p>

      <WeekStartPicker />

      {data && <CoverageHoursCard value={data.coverageHours} onSave={(h) => call('/templates/coverage-hours', 'PUT', h, (r) => (r.chain.ok ? 'Coverage hours saved' : 'Coverage hours saved: some open hours have no template'))} />}

      {data && (
        <div className={errors.length ? 'gap-alert' : 'issue warning'} role={errors.length ? 'alert' : 'status'} style={errors.length ? {} : { background: 'var(--ok-bg)', color: 'var(--ok)', borderColor: 'var(--ok)' }}>
          {errors.length ? (
            <>
              <span className="gap-word">GAP</span> {is247 ? 'The weekly template chain is broken:' : 'Some open hours have no template:'}
              <ul>{errors.map((p, i) => <li key={i}>{p.message}</li>)}</ul>
            </>
          ) : is247 ? (
            '✓ Active templates cover all 168 hours of the week: no gaps.'
          ) : (
            '✓ Active templates cover all of your open hours.'
          )}
        </div>
      )}
      {warnings.length > 0 && (
        <details className="issue warning">
          <summary>{warnings.length === 1 ? '1 note' : `${warnings.length} notes`} (not errors)</summary>
          <ul style={{ margin: '4px 0 0', paddingLeft: 20 }}>{warnings.map((p, i) => <li key={i}>{p.message}</li>)}</ul>
        </details>
      )}

      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Name</th><th>Starts</th><th>Ends</th><th>Duration</th><th>Position</th><th>People</th><th>Unpaid break</th><th>Crosses midnight</th><th>Early start allowed</th><th>Active</th>
            </tr>
          </thead>
          <tbody>
            {[...(data?.templates ?? [])]
              .sort((a, b) => dayIndex(a.dayOfWeek) - dayIndex(b.dayOfWeek) || a.startTime.localeCompare(b.startTime))
              .map((t) => (
              <tr key={t.id} style={t.active ? {} : { opacity: 0.6 }}>
                <td>
                  {positionName(t.positionId) && <span className="position-dot" style={{ background: positionName(t.positionId)!.color }} aria-hidden="true" />}
                  {t.name}
                </td>
                <td>
                  <label className="sr-only" htmlFor={`st-${t.id}`}>Start time for {t.name}</label>
                  {short(t.dayOfWeek)}{' '}
                  <input id={`st-${t.id}`} type="time" defaultValue={t.startTime} onBlur={(e) => e.target.value !== t.startTime && save(t.id, { startTime: e.target.value })} />
                </td>
                <td>{endLabel(t)}</td>
                <td>
                  <label className="sr-only" htmlFor={`du-${t.id}`}>Duration hours for {t.name}</label>
                  <input id={`du-${t.id}`} type="number" min={0.25} max={24} step={0.25} style={{ width: 80 }} defaultValue={t.durationMinutes / 60}
                    onBlur={(e) => Number(e.target.value) * 60 !== t.durationMinutes && save(t.id, { durationMinutes: Math.round(Number(e.target.value) * 60) })} /> h
                </td>
                <td>
                  <label className="sr-only" htmlFor={`po-${t.id}`}>Position for {t.name}</label>
                  <select id={`po-${t.id}`} value={t.positionId ?? ''} onChange={(e) => save(t.id, { positionId: e.target.value || null })}>
                    <option value="">Any</option>
                    {positions.filter((p) => p.active || p.id === t.positionId).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </select>
                </td>
                <td>
                  <label className="sr-only" htmlFor={`hc-${t.id}`}>People needed for {t.name}</label>
                  <input id={`hc-${t.id}`} type="number" min={1} max={50} style={{ width: 64 }} defaultValue={t.headcount}
                    onBlur={(e) => Number(e.target.value) !== t.headcount && save(t.id, { headcount: Math.max(1, Math.round(Number(e.target.value))) })} />
                </td>
                <td>
                  <label className="sr-only" htmlFor={`br-${t.id}`}>Unpaid break minutes for {t.name}</label>
                  <input id={`br-${t.id}`} type="number" min={0} max={240} step={5} style={{ width: 70 }} defaultValue={t.breakMinutes}
                    onBlur={(e) => Number(e.target.value) !== t.breakMinutes && save(t.id, { breakMinutes: Math.max(0, Math.round(Number(e.target.value))) })} /> min
                </td>
                <td>{t.crossesMidnight ? 'Yes' : 'No'}</td>
                <td>
                  <input type="checkbox" aria-label={`Early start allowed for ${t.name}`} checked={t.earlyStartAllowed} onChange={(e) => save(t.id, { earlyStartAllowed: e.target.checked })} style={{ minHeight: 0 }} />
                  {t.earlyStartAllowed && ` up to ${hours(t.maxEarlyStartMinutes)}`}
                </td>
                <td><input type="checkbox" aria-label={`${t.name} active`} checked={t.active} onChange={(e) => save(t.id, { active: e.target.checked })} style={{ minHeight: 0 }} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h2>Add a shift block</h2>
      <p className="muted" style={{ marginTop: 0 }}>Pick several days to create the same block on each (e.g. Mon–Fri 9:00 for 8 hours).</p>
      <div className="row" style={{ marginBottom: 8 }}>
        <span className="day-checks" role="group" aria-label="Days">
          {weekdayOrder().map((d) => (
            <label key={d}>
              <input
                type="checkbox"
                checked={draft.days.includes(d)}
                onChange={(e) => setDraft({ ...draft, days: e.target.checked ? [...draft.days, d] : draft.days.filter((x) => x !== d) })}
              />
              {short(d)}
            </label>
          ))}
        </span>
        <button className="secondary" onClick={() => setDraft({ ...draft, days: [1, 2, 3, 4, 5] })}>Weekdays</button>
        <button className="secondary" onClick={() => setDraft({ ...draft, days: DAYS })}>Every day</button>
      </div>
      <div className="row">
        <label className="sr-only" htmlFor="tn">Name</label>
        <input id="tn" placeholder="Name, e.g. Front counter" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
        <label htmlFor="tt">Start</label>
        <input id="tt" type="time" value={draft.startTime} onChange={(e) => setDraft({ ...draft, startTime: e.target.value })} />
        <label htmlFor="th">Hours</label>
        <input id="th" type="number" min={0.25} max={24} step={0.25} style={{ width: 80 }} value={draft.durationMinutes / 60} onChange={(e) => setDraft({ ...draft, durationMinutes: Math.round(Number(e.target.value) * 60) })} />
        <label htmlFor="tp">Position</label>
        <select id="tp" value={draft.positionId} onChange={(e) => setDraft({ ...draft, positionId: e.target.value })}>
          <option value="">Any</option>
          {positions.filter((p) => p.active).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        <label htmlFor="thc">People</label>
        <input id="thc" type="number" min={1} max={50} style={{ width: 64 }} value={draft.headcount} onChange={(e) => setDraft({ ...draft, headcount: Math.max(1, Math.round(Number(e.target.value))) })} />
        <label htmlFor="tb">Break</label>
        <input id="tb" type="number" min={0} max={240} step={5} style={{ width: 70 }} value={draft.breakMinutes} onChange={(e) => setDraft({ ...draft, breakMinutes: Math.max(0, Math.round(Number(e.target.value))) })} /> min
        <button
          disabled={!draft.name || !draft.days.length}
          onClick={async () => {
            const { positionId, ...rest } = draft;
            if (await save(null, { ...rest, positionId: positionId || null } as unknown as typeof draft)) setDraft({ ...emptyDraft, days: draft.days });
          }}
        >
          Add {draft.days.length > 1 ? `${draft.days.length} templates` : 'template'}
        </button>
      </div>

      {data && (
        <PositionsCard
          positions={positions}
          onAdd={(p) => call('/templates/positions', 'POST', p, () => `Position ${p.name} added`, true)}
          onUpdate={(id, p) => call(`/templates/positions/${id}`, 'PUT', p, () => 'Position saved', true)}
        />
      )}
    </>
  );
}
