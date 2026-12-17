import { useEffect, useState } from 'react';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { api } from '../api';
import { fmt } from '../time';
import { actionText, type ActivityEntry } from '../components/History';
import { useStackLabels } from '../components/stackTable';

interface Options {
  people: { id: string; name: string; role: 'Admin' | 'Worker' }[];
  types: { id: string; label: string }[];
}

const FILTER_KEYS = ['who', 'type', 'from', 'to', 'q'] as const;

/**
 * The Activity log: every change in this business, newest first, 50 at a time. Filter by who
 * made the change, the type of change, dates, or words in the description (such as a worker's
 * name). Filters live in the page address, so a filtered view can be bookmarked or shared.
 */
export function ActivityLog() {
  const [params, setParams] = useSearchParams();
  const f = Object.fromEntries(FILTER_KEYS.map((k) => [k, params.get(k) ?? ''])) as Record<(typeof FILTER_KEYS)[number], string>;
  // Typing in the search box waits half a second before asking the server.
  const [words, setWords] = useState(f.q);
  // Phones: the filters fold away behind a Filters button.
  const [showFilters, setShowFilters] = useState(false);
  useEffect(() => setWords(f.q), [f.q]);
  useEffect(() => {
    if (words.trim() === f.q) return;
    const t = setTimeout(() => set('q', words.trim()), 500);
    return () => clearTimeout(t);
  });

  const set = (key: (typeof FILTER_KEYS)[number], value: string) =>
    setParams(
      (p) => {
        const next = new URLSearchParams(p);
        if (value) next.set(key, value);
        else next.delete(key);
        return next;
      },
      { replace: true },
    );
  const clear = () =>
    setParams(
      (p) => {
        const next = new URLSearchParams(p);
        FILTER_KEYS.forEach((k) => next.delete(k));
        return next;
      },
      { replace: true },
    );
  const filtered = FILTER_KEYS.some((k) => f[k]);
  const activeCount = FILTER_KEYS.filter((k) => f[k]).length;

  const options = useQuery({ queryKey: ['audit', 'options'], queryFn: () => api<Options>('/admin/activity/options') });
  const query = new URLSearchParams();
  if (f.who) query.set('userId', f.who);
  if (f.type) query.set('type', f.type);
  if (f.from) query.set('from', f.from);
  if (f.to) query.set('to', f.to);
  if (f.q) query.set('q', f.q);
  const log = useInfiniteQuery({
    queryKey: ['audit', 'list', query.toString()],
    queryFn: ({ pageParam }) => {
      const q = new URLSearchParams(query);
      if (pageParam) q.set('cursor', pageParam);
      return api<{ entries: ActivityEntry[]; nextCursor: string | null }>(`/admin/activity?${q}`);
    },
    initialPageParam: '',
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled: !(f.from && f.to && f.to < f.from),
  });
  const entries = log.data?.pages.flatMap((p) => p.entries) ?? [];
  const tableRef = useStackLabels();
  const badRange = !!f.from && !!f.to && f.to < f.from;

  return (
    <>
      <button
        type="button"
        className="secondary phone-only filters-toggle"
        aria-expanded={showFilters}
        aria-controls="activity-filters"
        onClick={() => setShowFilters((v) => !v)}
      >
        {showFilters ? 'Hide filters' : 'Filters'}
        {activeCount > 0 && <span className="badge">{activeCount} on</span>}
      </button>
      <div id="activity-filters" className={`filters collapsible${showFilters ? ' open' : ''}`} role="search" aria-label="Filter the Activity log">
        <label>
          Who
          <select value={f.who} onChange={(e) => set('who', e.target.value)}>
            <option value="">Anyone</option>
            {(options.data?.people ?? []).map((p) => (
              <option key={p.id} value={p.id}>{p.name} ({p.role})</option>
            ))}
          </select>
        </label>
        <label>
          Type of change
          <select value={f.type} onChange={(e) => set('type', e.target.value)}>
            <option value="">All changes</option>
            {(options.data?.types ?? []).map((t) => (
              <option key={t.id} value={t.id}>{t.label}</option>
            ))}
          </select>
        </label>
        <label>
          From
          <input type="date" value={f.from} max={f.to || undefined} onChange={(e) => set('from', e.target.value)} />
        </label>
        <label>
          To
          <input type="date" value={f.to} min={f.from || undefined} onChange={(e) => set('to', e.target.value)} />
        </label>
        <label style={{ flex: 1, minWidth: 180 }}>
          Search
          <input type="search" placeholder="A name or word, e.g. Ann" value={words} maxLength={100} onChange={(e) => setWords(e.target.value)} />
        </label>
        {filtered && <button className="secondary" onClick={clear}>Clear filters</button>}
      </div>

      {badRange && <p className="issue error" role="alert">The “To” date is before the “From” date.</p>}
      {log.isError && !badRange && <p className="issue error" role="alert">{(log.error as Error).message}</p>}
      {log.isLoading && <p role="status">Loading…</p>}
      {log.isSuccess && entries.length === 0 && <p>{filtered ? 'No changes match these filters.' : 'No changes recorded yet.'}</p>}

      {entries.length > 0 && (
        <div className="table-wrap">
          <table className="stack" ref={tableRef}>
            <thead>
              <tr><th>When</th><th>Who</th><th>Change</th><th>Details</th></tr>
            </thead>
            <tbody>
              {entries.map((a) => (
                <tr key={a.id}>
                  <td>{fmt(a.createdAt)}</td>
                  <td>{a.who}</td>
                  <td>{actionText(a.action)}</td>
                  <td>{a.summary}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="muted" role="status">
        {entries.length > 0 && `Showing ${entries.length} change${entries.length === 1 ? '' : 's'}${log.hasNextPage ? '' : ' (all of them)'}.`}
      </p>
      {log.hasNextPage && (
        <button className="secondary" disabled={log.isFetchingNextPage} onClick={() => void log.fetchNextPage()}>
          {log.isFetchingNextPage ? 'Loading…' : 'Load more'}
        </button>
      )}
    </>
  );
}
