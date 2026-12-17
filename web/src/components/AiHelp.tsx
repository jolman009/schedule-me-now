import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import { fmt, localDay } from '../time';
import { errorText, useUi } from './ui';

type ModelChoice = 'opus' | 'haiku';
interface AiSettings {
  enabled: boolean;
  agreedAt: string | null;
  agreedBy: string | null;
  model: ModelChoice;
  monthlyCapUsd: number;
}
export interface AiStatus {
  /** Why AI can't run on this server at all (no key, or turned off), or null. */
  serverProblem: string | null;
  settings: AiSettings;
  /** Only the owner can change AI help. */
  canChange: boolean;
  monthSpendUsd: number;
  nextMonth: string;
  models: { id: ModelChoice; label: string }[];
  limits: { callsPerHour: number; keepDays: number };
}
interface AiCall {
  id: string;
  feature: string;
  model: string;
  status: 'OK' | 'REFUSED' | 'INVALID' | 'ERROR';
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  prompt: string;
  answer: string;
  error: string | null;
  createdBy: string | null;
  createdAt: string;
}

export const AI_STATUS_KEY = ['ai-status'] as const;
export const useAiStatus = () => useQuery({ queryKey: AI_STATUS_KEY, queryFn: () => api<AiStatus>('/ai/status'), staleTime: 60_000 });

/** True when summaries can be asked for (the server has a key and the owner turned AI on). */
export function useAiOn() {
  const q = useAiStatus();
  return !!q.data && !q.data.serverProblem && q.data.settings.enabled;
}

const EXAMPLES = ['Who worked the most overtime last month?', 'Who is off next Friday?', 'Which shifts next week still have open spots?'];

interface AskLookup {
  label: string;
  input: { from?: string; to?: string; worker?: string | null } & Record<string, unknown>;
  ok: boolean;
}
type AskReply = { status: 'OK'; answer: string; lookups: AskLookup[] } | { status: string; message: string; lookups: AskLookup[] };

const shortDay = (d: string) => {
  const dt = localDay(d);
  return dt.isValid ? dt.toFormat('LLL d') : d;
};
function lookupText(l: AskLookup) {
  const parts: string[] = [];
  if (l.input.from && l.input.to) parts.push(l.input.from === l.input.to ? shortDay(l.input.from) : `${shortDay(l.input.from)} – ${shortDay(l.input.to)}`);
  if (l.input.worker) parts.push(String(l.input.worker));
  return `${l.label}${parts.length ? ` (${parts.join(', ')})` : ''}${l.ok ? '' : ' – failed'}`;
}

/**
 * Reports → Ask: a question in plain words, answered by AI from read-only lookups of this business's
 * schedule. Shows which lookups it used. Nothing shows when AI help is off.
 */
export function AiAsk() {
  const on = useAiOn();
  const qc = useQueryClient();
  const [question, setQuestion] = useState('');
  const [asked, setAsked] = useState('');
  const [reply, setReply] = useState<AskReply | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  if (!on) return null;

  const ask = async (text: string) => {
    const qText = text.trim();
    if (qText.length < 3 || busy) return;
    setBusy(true);
    setError('');
    setReply(null);
    setAsked(qText);
    try {
      setReply(await api<AskReply>('/ai/ask', { method: 'POST', json: { question: qText } }));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
      void qc.invalidateQueries({ queryKey: AI_STATUS_KEY });
      void qc.invalidateQueries({ queryKey: ['ai-calls'] });
    }
  };

  return (
    <section className="card ai-ask no-print" aria-labelledby="ask-h">
      <h2 id="ask-h" style={{ marginTop: 0 }}>
        Ask in plain words
      </h2>
      <form
        className="ai-ask-row"
        onSubmit={(e) => {
          e.preventDefault();
          void ask(question);
        }}
      >
        <label htmlFor="ask-q" className="sr-only">
          Your question
        </label>
        <input
          id="ask-q"
          value={question}
          maxLength={500}
          placeholder="Who worked the most overtime last month?"
          onChange={(e) => setQuestion(e.target.value)}
        />
        <button type="submit" disabled={busy || question.trim().length < 3}>
          {busy ? 'Looking…' : 'Ask'}
        </button>
      </form>
      <div className="ai-examples">
        <span className="muted small">Try:</span>
        {EXAMPLES.map((x) => (
          <button
            key={x}
            type="button"
            className="secondary small"
            disabled={busy}
            onClick={() => {
              setQuestion(x);
              void ask(x);
            }}
          >
            {x}
          </button>
        ))}
      </div>
      {busy && (
        <p className="muted" role="status">
          Looking it up…
        </p>
      )}
      {error && <p className="issue error">{error}</p>}
      {reply && (
        <div className="ai-summary" aria-live="polite">
          <p className="muted small" style={{ margin: 0 }}>
            {asked}
          </p>
          {reply.status === 'OK' && 'answer' in reply ? (
            <p className="ai-answer">{reply.answer}</p>
          ) : (
            <p className="ai-answer">Couldn’t answer: {'message' in reply ? reply.message : 'try again later.'}</p>
          )}
          {reply.lookups.length > 0 && <p className="muted small" style={{ margin: 0 }}>Looked up: {reply.lookups.map(lookupText).join('; ')}</p>}
          {reply.status === 'OK' && (
            <p className="muted small" style={{ margin: 0 }}>
              Written by AI from your schedule data. Check important numbers in the reports.
            </p>
          )}
        </div>
      )}
    </section>
  );
}

const money = (n: number) => `$${n.toFixed(n > 0 && n < 0.01 ? 4 : 2)}`;

type SummaryReply = { status: 'OK'; summary: string; points: string[]; cached: boolean } | { status: string; message: string };

/**
 * A short AI summary of one waiting request. Shows nothing while AI is off; deciding never
 * waits for it. The server reuses a summary while the request's facts stay the same.
 */
export function AiSummary({ kind, id }: { kind: 'time-off' | 'shift-request'; id: string }) {
  const on = useAiOn();
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['ai-summary', kind, id],
    queryFn: () => api<SummaryReply>('/ai/summary', { method: 'POST', json: { kind, id } }),
    enabled: on,
    staleTime: 5 * 60_000,
    retry: false,
  });
  // A new call changes this month's spending.
  useEffect(() => {
    if (q.data && 'cached' in q.data && !q.data.cached) void qc.invalidateQueries({ queryKey: AI_STATUS_KEY });
  }, [q.data, qc]);
  if (!on) return null;
  if (q.isLoading) return <p className="ai-summary muted" role="status">AI summary: writing…</p>;
  if (q.isError) return <p className="ai-summary muted">AI summary unavailable: {errorText(q.error)}</p>;
  const d = q.data!;
  if (d.status === 'OFF' || d.status === 'SERVER') return null;
  if (d.status !== 'OK' || !('summary' in d)) return <p className="ai-summary muted">AI summary unavailable: {'message' in d ? d.message : 'try again later.'}</p>;
  return (
    <div className="ai-summary" aria-label="AI summary">
      <p style={{ margin: 0 }}>
        <span className="badge">AI summary</span> {d.summary}
      </p>
      {d.points.length > 0 && (
        <ul>
          {d.points.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      )}
      <p className="muted small" style={{ margin: 0 }}>Written by AI from this request’s details. Check it before deciding.</p>
    </div>
  );
}

/** Settings → AI help: the owner's switch, what is sent, spending and the call log. */
export function AiHelpSettings() {
  const { toast } = useUi();
  const qc = useQueryClient();
  const q = useAiStatus();
  const calls = useQuery({ queryKey: ['ai-calls'], queryFn: () => api<{ calls: AiCall[] }>('/ai/calls') });
  const [model, setModel] = useState<ModelChoice>('opus');
  const [cap, setCap] = useState('5');
  const [agree, setAgree] = useState(false);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (!q.data) return;
    setModel(q.data.settings.model);
    setCap(String(q.data.settings.monthlyCapUsd));
  }, [q.data]);
  if (!q.data) return null;
  const s = q.data.settings;
  const capNumber = Number(cap);
  const capOk = cap.trim() !== '' && Number.isFinite(capNumber) && capNumber >= 0 && capNumber <= 500;

  const save = async (enabled: boolean) => {
    setSaving(true);
    try {
      await api('/ai/settings', { method: 'PUT', json: { enabled, agree: enabled ? agree || s.enabled : undefined, model, monthlyCapUsd: capNumber } });
      await qc.invalidateQueries({ queryKey: AI_STATUS_KEY });
      void qc.invalidateQueries({ queryKey: ['ai-summary'] });
      setAgree(false);
      toast('success', enabled ? (s.enabled ? 'AI help settings saved' : 'AI help is on') : 'AI help is off');
    } catch (e) {
      toast('error', errorText(e));
    } finally {
      setSaving(false);
    }
  };
  const changed = model !== s.model || capNumber !== s.monthlyCapUsd;
  const list = calls.data?.calls ?? [];

  return (
    <>
      <h2 id="ai-h">AI help</h2>
      <section className="card" style={{ maxWidth: 640 }} aria-labelledby="ai-h">
        <p style={{ marginTop: 0 }}>
          When it’s on, each time-off and shift request on <strong>Needs attention</strong> gets a short summary: the shifts it affects, whether a
          shift would be short, who could cover, and any time-off rule warnings. The <strong>Reports</strong> page also gets an{' '}
          <strong>Ask</strong> box for questions like “Who worked the most overtime last month?”. AI never decides or changes anything.
        </p>
        {q.data.serverProblem && <p className="issue warning">{q.data.serverProblem}</p>}

        <h3>What is sent</h3>
        <p className="muted" style={{ marginTop: 0 }}>
          Worker names, shift names and times, hours, request dates and types, the notes on requests and time off, and (for questions about it)
          the activity log are sent to Anthropic’s Claude API. For a question, only what the AI looks up to answer it is sent. Email addresses
          and phone numbers are never sent. Every call is listed below with exactly what was sent, and kept for{' '}
          {q.data.limits.keepDays} days.
        </p>

        <p>
          Status: <strong>{s.enabled ? 'On' : 'Off'}</strong>
          {s.enabled && s.agreedAt && <span className="muted"> · turned on {fmt(s.agreedAt)}{s.agreedBy ? ` by ${s.agreedBy}` : ''}</span>}
        </p>
        <p>
          This month: <strong>{money(q.data.monthSpendUsd)}</strong> of {money(s.monthlyCapUsd)}. The count starts again on {localDay(q.data.nextMonth).toFormat('ccc LLL d')}.
        </p>

        {q.data.canChange ? (
          <>
            <div className="grid-2">
              <div className="field">
                <label htmlFor="ai-model">Model</label>
                <select id="ai-model" value={model} onChange={(e) => setModel(e.target.value as ModelChoice)}>
                  {q.data.models.map((m) => (
                    <option key={m.id} value={m.id}>{m.label}</option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="ai-cap">Monthly limit (US $)</label>
                <input id="ai-cap" type="number" min={0} max={500} step={1} inputMode="decimal" value={cap} onChange={(e) => setCap(e.target.value)} aria-invalid={!capOk} />
              </div>
            </div>
            <p className="muted small">
              A summary costs about 1 to 2 cents with Opus, much less with Haiku. At the limit, AI help stops until next month. There’s also a limit of{' '}
              {q.data.limits.callsPerHour} calls an hour.
            </p>
            {!s.enabled && (
              <label className="ai-agree">
                <input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} /> I agree that the details above are sent to
                Anthropic to write summaries.
              </label>
            )}
            <div className="toolbar" style={{ marginTop: 8 }}>
              {s.enabled ? (
                <>
                  <button disabled={saving || !changed || !capOk} onClick={() => void save(true)}>Save AI help</button>
                  <button className="secondary" disabled={saving} onClick={() => void save(false)}>Turn AI help off</button>
                </>
              ) : (
                <button disabled={saving || !agree || !capOk || !!q.data.serverProblem} onClick={() => void save(true)}>Turn AI help on</button>
              )}
            </div>
          </>
        ) : (
          <p className="muted">Only the business owner can turn AI help on or off and set its limit.</p>
        )}

        <details style={{ marginTop: 12 }}>
          <summary>Recent AI calls ({list.length})</summary>
          {list.length === 0 ? (
            <p className="muted">No calls yet.</p>
          ) : (
            <ul className="ai-calls">
              {list.map((c) => (
                <li key={c.id}>
                  <details>
                    <summary>
                      {fmt(c.createdAt)} · {c.feature === 'SUMMARY' ? 'Summary' : c.feature} ·{' '}
                      <span className={`badge ${c.status === 'OK' ? 'ok' : 'warn'}`}>{c.status === 'OK' ? 'OK' : c.status.toLowerCase()}</span> · {money(c.costUsd)}
                    </summary>
                    <p className="muted small">
                      {c.model} · {c.inputTokens} tokens in, {c.outputTokens} out{c.createdBy ? ` · ${c.createdBy}` : ''}
                      {c.error ? ` · ${c.error}` : ''}
                    </p>
                    <p className="small"><strong>Sent</strong></p>
                    <pre className="ai-pre">{c.prompt}</pre>
                    {c.answer && (
                      <>
                        <p className="small"><strong>Answer</strong></p>
                        <pre className="ai-pre">{c.answer}</pre>
                      </>
                    )}
                  </details>
                </li>
              ))}
            </ul>
          )}
        </details>
      </section>
    </>
  );
}
