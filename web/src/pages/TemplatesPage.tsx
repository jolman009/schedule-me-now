import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { WEEKDAY_NAMES, formatHHMM, parseHHMM } from '@shift/core';
import { api } from '../api';
import type { ChainProblem, Template } from '../types';
import { getWeekStart, hours, weekdayOrder } from '../time';
import { errorText, useUi } from '../components/ui';

interface Res { templates: Template[]; chain: { ok: boolean; problems: ChainProblem[] } }

const endLabel = (t: Template) => {
  const end = parseHHMM(t.startTime) + t.durationMinutes;
  const day = Math.floor(end / 1440);
  const label = formatHHMM(end % 1440);
  return day ? `${WEEKDAY_NAMES[((t.dayOfWeek - 1 + day) % 7) + 1].slice(0, 3)} ${label}` : label === '00:00' ? '24:00' : label;
};

/** Position of an ISO weekday in the business's week (0 = first day). */
const dayIndex = (isoDay: number) => (isoDay - getWeekStart() + 7) % 7;

export function TemplatesPage() {
  const q = useQuery({ queryKey: ['templates'], queryFn: () => api<Res>('/templates') });
  const qc = useQueryClient();
  const { toast } = useUi();
  const [draft, setDraft] = useState({ name: '', dayOfWeek: 1, startTime: '08:00', durationMinutes: 480, earlyStartAllowed: false });

  const save = async (id: string | null, body: Partial<Template>) => {
    try {
      const r = await api<Res>(id ? `/templates/${id}` : '/templates', { method: id ? 'PUT' : 'POST', json: body });
      qc.setQueryData(['templates'], r);
      toast(r.chain.ok ? 'success' : 'warning', r.chain.ok ? 'Template saved — weekly chain is gap-free' : 'Saved, but the weekly chain now has problems');
    } catch (e) {
      toast('error', errorText(e));
    }
  };

  const data = q.data;
  return (
    <>
      <h1>Shift templates</h1>
      <p className="muted">
        Templates define each week's shifts. A shift belongs to the day it starts on. Durations are wall-clock: a 12h shift from 8pm always ends at 8am,
        even on daylight-saving nights (real time: 11h or 13h). Changes apply when you generate new weeks.
      </p>
      {data && (
        <div className={data.chain.ok ? 'issue warning' : 'gap-alert'} role={data.chain.ok ? 'status' : 'alert'} style={data.chain.ok ? { background: 'var(--ok-bg)', color: 'var(--ok)', borderColor: 'var(--ok)' } : {}}>
          {data.chain.ok ? '✓ Active templates form one continuous 168-hour chain: no gaps, no overlaps.' : (
            <>
              <span className="gap-word">GAP</span> The weekly template chain is broken:
              <ul>{data.chain.problems.map((p, i) => <li key={i}>{p.message}</li>)}</ul>
            </>
          )}
        </div>
      )}
      <div className="table-wrap">
        <table>
          <thead><tr><th>Name</th><th>Starts</th><th>Ends</th><th>Duration</th><th>Crosses midnight</th><th>Early start allowed</th><th>Active</th></tr></thead>
          <tbody>
            {[...(data?.templates ?? [])]
              .sort((a, b) => dayIndex(a.dayOfWeek) - dayIndex(b.dayOfWeek) || a.startTime.localeCompare(b.startTime))
              .map((t) => (
              <tr key={t.id} style={t.active ? {} : { opacity: 0.6 }}>
                <td>{t.name}</td>
                <td>
                  <label className="sr-only" htmlFor={`st-${t.id}`}>Start time for {t.name}</label>
                  {WEEKDAY_NAMES[t.dayOfWeek].slice(0, 3)}{' '}
                  <input id={`st-${t.id}`} type="time" defaultValue={t.startTime} onBlur={(e) => e.target.value !== t.startTime && save(t.id, { startTime: e.target.value })} />
                </td>
                <td>{endLabel(t)}</td>
                <td>
                  <label className="sr-only" htmlFor={`du-${t.id}`}>Duration hours for {t.name}</label>
                  <input id={`du-${t.id}`} type="number" min={0.25} max={24} step={0.25} style={{ width: 80 }} defaultValue={t.durationMinutes / 60}
                    onBlur={(e) => Number(e.target.value) * 60 !== t.durationMinutes && save(t.id, { durationMinutes: Math.round(Number(e.target.value) * 60) })} /> h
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
      <h2>Add a template</h2>
      <div className="row">
        <label className="sr-only" htmlFor="tn">Name</label>
        <input id="tn" placeholder="Name" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
        <label className="sr-only" htmlFor="td">Day</label>
        <select id="td" value={draft.dayOfWeek} onChange={(e) => setDraft({ ...draft, dayOfWeek: Number(e.target.value) })}>
          {weekdayOrder().map((d) => <option key={d} value={d}>{WEEKDAY_NAMES[d]}</option>)}
        </select>
        <label className="sr-only" htmlFor="tt">Start</label>
        <input id="tt" type="time" value={draft.startTime} onChange={(e) => setDraft({ ...draft, startTime: e.target.value })} />
        <label className="sr-only" htmlFor="th">Hours</label>
        <input id="th" type="number" style={{ width: 90 }} value={draft.durationMinutes / 60} onChange={(e) => setDraft({ ...draft, durationMinutes: Math.round(Number(e.target.value) * 60) })} />
        <button disabled={!draft.name} onClick={() => save(null, draft)}>Add template</button>
      </div>
    </>
  );
}
