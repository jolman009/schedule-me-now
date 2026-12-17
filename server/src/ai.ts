import Anthropic from '@anthropic-ai/sdk';
import type { BetaMessage, MessageCreateParamsNonStreaming } from '@anthropic-ai/sdk/resources/beta/messages/messages';
import { createHash } from 'node:crypto';
import type { z } from 'zod';
import { addDays, localWallToUtc } from '@shift/core';
import { prisma } from './infra';
import { type Org, todayIn } from './schedule';

/**
 * AI help: calls to the Claude API, for businesses that turned it on in Settings.
 *
 *  - Off until the owner agrees to what is sent. A server setting (AI_DISABLED=1) turns it off
 *    for everyone, and without ANTHROPIC_API_KEY it's simply unavailable.
 *  - Every call is saved in AiCall (feature, model, tokens, cost, prompt and answer) for 30 days,
 *    so the owner can see what was sent. Prompts never go to the server logs.
 *  - Each business has a monthly spending cap; over it, AI stops until next month.
 *  - Answers must fit a fixed shape (checked with zod) before anything is shown.
 *  - Nothing waits on AI: callers show the plain data when it's off or fails.
 */

export const AI_SETTING_KEY = 'ai';

export const AI_MODELS = {
  opus: { id: 'claude-opus-5-5', label: 'Claude Opus 5.5 (best answers)' },
  haiku: { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5 (about a fortieth of the cost)' },
} as const;
export type AiModelChoice = keyof typeof AI_MODELS;

export interface AiSettings {
  enabled: boolean;
  /** When and by whom AI was turned on (they agreed to what is sent). */
  agreedAt: string | null;
  agreedBy: string | null;
  model: AiModelChoice;
  /** US dollars per calendar month (business time). 0 stops all calls. */
  monthlyCapUsd: number;
}

export const DEFAULT_AI_SETTINGS: AiSettings = { enabled: false, agreedAt: null, agreedBy: null, model: 'opus', monthlyCapUsd: 5 };

/** Calls per business per hour, on top of the monthly cap. Stops a runaway page or script. */
export const AI_CALLS_PER_HOUR = 120;
/** How long call records (with their prompts) are kept. */
export const AI_KEEP_DAYS = 30;

/** US dollars per million tokens. Unknown models (a future fallback) are priced at the top row. */
const PRICES: Record<string, { input: number; output: number; cacheRead: number; cacheWrite: number }> = {
  'claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  'claude-haiku-5-5': { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
  'claude-opus-5': { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
  'claude-opus-4-8': { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
};
const FALLBACK_PRICE = PRICES['claude-opus-5'];

export interface Usage {
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
}

/** Cost of one call in millionths of a dollar (rounded up, so the cap is never undercounted). */
export function costMicros(model: string, usage: Usage) {
  const p = PRICES[model] ?? FALLBACK_PRICE;
  const dollarsPerMillion =
    usage.input_tokens * p.input +
    usage.output_tokens * p.output +
    (usage.cache_read_input_tokens ?? 0) * p.cacheRead +
    (usage.cache_creation_input_tokens ?? 0) * p.cacheWrite;
  // tokens × ($ per million tokens) = millionths of a dollar.
  return Math.ceil(dollarsPerMillion);
}

// ---------- the client ----------

/** The one call we make. Tests swap in a fake. */
export interface AiClient {
  create(params: MessageCreateParamsNonStreaming): Promise<BetaMessage>;
}

let testClient: AiClient | null = null;
let realClient: AiClient | null = null;

/** Tests only: use this instead of the Claude API (null to go back). */
export function setAiClientForTests(client: AiClient | null) {
  testClient = client;
}

/** Why AI can't run at all on this server, or null when it can. */
export function serverAiProblem(env: NodeJS.ProcessEnv = process.env): string | null {
  if (env.AI_DISABLED === '1') return 'AI is turned off on this server.';
  if (testClient) return null;
  if (!(env.ANTHROPIC_API_KEY ?? '').trim()) return 'AI isn’t set up on this server yet (no Claude API key).';
  return null;
}

export function aiClient(): AiClient {
  if (testClient) return testClient;
  if (!realClient) {
    // Reads ANTHROPIC_API_KEY. Two quick retries for overloads; the page never waits long.
    const sdk = new Anthropic({ maxRetries: 2, timeout: 60_000 });
    realClient = { create: (params) => sdk.beta.messages.create(params) };
  }
  return realClient;
}

// ---------- settings, spend and limits ----------

export async function getAiSettings(org: Pick<Org, 'organizationId'>): Promise<AiSettings> {
  const row = await prisma.setting.findUnique({ where: { organizationId_key: { organizationId: org.organizationId, key: AI_SETTING_KEY } } });
  const saved = row ? (JSON.parse(row.value) as Partial<AiSettings>) : {};
  const s = { ...DEFAULT_AI_SETTINGS, ...saved };
  if (!(s.model in AI_MODELS)) s.model = DEFAULT_AI_SETTINGS.model;
  return s;
}

export async function saveAiSettings(org: Pick<Org, 'organizationId'>, settings: AiSettings) {
  const value = JSON.stringify(settings);
  await prisma.setting.upsert({
    where: { organizationId_key: { organizationId: org.organizationId, key: AI_SETTING_KEY } },
    create: { organizationId: org.organizationId, key: AI_SETTING_KEY, value },
    update: { value },
  });
}

/** Start of this calendar month and of the next, in the business's time zone. */
export function monthBounds(org: Org) {
  const today = todayIn(org);
  const first = `${today.slice(0, 7)}-01`;
  const [y, m] = first.split('-').map(Number);
  const next = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`;
  return { from: localWallToUtc(first, 0, org.tz), to: localWallToUtc(next, 0, org.tz), nextMonth: next };
}

/** Dollars spent on AI this calendar month. */
export async function monthSpendUsd(org: Org) {
  const { from } = monthBounds(org);
  const sum = await prisma.aiCall.aggregate({ where: { organizationId: org.organizationId, createdAt: { gte: from } }, _sum: { costMicros: true } });
  return (sum._sum.costMicros ?? 0) / 1_000_000;
}

export type AiOffReason = 'SERVER' | 'OFF' | 'CAP' | 'BUSY';

export class AiUnavailable extends Error {
  constructor(
    public reason: AiOffReason,
    message: string,
  ) {
    super(message);
  }
}

/** Throws AiUnavailable (with words for the owner) when this business can't use AI right now. */
export async function assertAiReady(org: Org, settings?: AiSettings) {
  const problem = serverAiProblem();
  if (problem) throw new AiUnavailable('SERVER', problem);
  const s = settings ?? (await getAiSettings(org));
  if (!s.enabled) throw new AiUnavailable('OFF', 'AI help is off. The owner can turn it on in Settings.');
  const spent = await monthSpendUsd(org);
  if (spent >= s.monthlyCapUsd) {
    const { nextMonth } = monthBounds(org);
    throw new AiUnavailable('CAP', `AI help reached this month’s $${s.monthlyCapUsd.toFixed(2)} limit. It starts again on ${nextMonth}, or the owner can raise the limit in Settings.`);
  }
  const hourAgo = new Date(Date.now() - 3_600_000);
  const recent = await prisma.aiCall.count({ where: { organizationId: org.organizationId, createdAt: { gte: hourAgo } } });
  if (recent >= AI_CALLS_PER_HOUR) throw new AiUnavailable('BUSY', 'AI help has been used a lot in the last hour. Please try again later.');
  return s;
}

/** Delete call records older than AI_KEEP_DAYS for this business. Cheap; runs with each call. */
export async function sweepOldCalls(org: Org) {
  const cutoff = localWallToUtc(addDays(todayIn(org), -AI_KEEP_DAYS, org.tz), 0, org.tz);
  await prisma.aiCall.deleteMany({ where: { organizationId: org.organizationId, createdAt: { lt: cutoff } } });
}

/** A short fingerprint of the facts sent, so the same facts reuse the same answer. */
export function fingerprint(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 24);
}

// ---------- one call ----------

/** Tokens and cost of one response (priced by the model that actually answered). */
export function usedBy(message: BetaMessage, requested: string) {
  const usage = message.usage as Usage;
  const model = message.model || requested;
  return {
    model,
    inputTokens: usage.input_tokens ?? 0,
    outputTokens: usage.output_tokens ?? 0,
    cacheReadTokens: usage.cache_read_input_tokens ?? 0,
    cacheWriteTokens: usage.cache_creation_input_tokens ?? 0,
    costMicros: costMicros(model, usage),
  };
}

/** The text blocks of a response, joined. */
export function textOf(message: BetaMessage) {
  return message.content
    .filter((b): b is Extract<typeof b, { type: 'text' }> => b.type === 'text')
    .map((b) => b.text)
    .join('');
}

/** Opus 5.5 can decline a request it misreads as unsafe; the API then retries it on Anthropic's
 *  recommended fallback model in the same call. Haiku has no server-side fallback. */
export function withFallback(params: MessageCreateParamsNonStreaming, settings: AiSettings) {
  if (settings.model === 'opus') {
    params.betas = ['server-side-fallback-2026-07-01'];
    params.fallbacks = 'default';
  }
  return params;
}

export interface AiRequest<T> {
  feature: 'SUMMARY' | 'ASK';
  /** Fixed instructions (cached by the API, so keep them identical between calls). */
  system: string;
  /** The facts for this call. */
  prompt: string;
  /** JSON schema the answer must follow (sent to the API) and the same shape in zod (checked here). */
  jsonSchema: Record<string, unknown>;
  shape: z.ZodType<T>;
  entityType?: string;
  entityId?: string;
  versionKey?: string;
  createdBy?: string;
  maxTokens?: number;
}

export type AiResult<T> = { ok: true; value: T; callId: string; model: string } | { ok: false; status: 'REFUSED' | 'INVALID' | 'ERROR'; message: string; callId: string };

/** Words for a failed API call. Never includes the key or the prompt. */
export function describeError(e: unknown) {
  if (e instanceof Anthropic.AuthenticationError) return 'The Claude API key was refused. Check ANTHROPIC_API_KEY in Vercel.';
  if (e instanceof Anthropic.RateLimitError) return 'The Claude API is busy (rate limited). Try again shortly.';
  if (e instanceof Anthropic.APIError) return `The Claude API returned an error (${e.status ?? 'no status'}).`;
  return 'Could not reach the Claude API.';
}

/**
 * Run one call for a business that's ready (call assertAiReady first) and record it.
 * Returns the checked answer, or why there isn't one. Never throws for API problems.
 */
export async function runAi<T>(org: Org, settings: AiSettings, req: AiRequest<T>): Promise<AiResult<T>> {
  const model = AI_MODELS[settings.model].id;
  const params: MessageCreateParamsNonStreaming = {
    model,
    max_tokens: req.maxTokens ?? 4000,
    system: [{ type: 'text', text: req.system, cache_control: { type: 'ephemeral' } }],
    messages: [{ role: 'user', content: req.prompt }],
    output_config: { effort: 'low', format: { type: 'json_schema', schema: req.jsonSchema } },
  };
  withFallback(params, settings);

  const base = {
    organizationId: org.organizationId,
    feature: req.feature,
    entityType: req.entityType ?? null,
    entityId: req.entityId ?? null,
    versionKey: req.versionKey ?? null,
    prompt: req.prompt,
    createdBy: req.createdBy ?? null,
  };

  let message: BetaMessage;
  try {
    message = await aiClient().create(params);
  } catch (e) {
    const error = describeError(e);
    const row = await prisma.aiCall.create({ data: { ...base, model, status: 'ERROR', error } });
    await sweepOldCalls(org);
    return { ok: false, status: 'ERROR', message: error, callId: row.id };
  }

  const used = usedBy(message, model);
  const text = textOf(message);

  // Check the stop reason before reading the answer: a refusal (from every model tried) has none.
  if (message.stop_reason === 'refusal') {
    const error = 'The AI declined to answer this one.';
    const row = await prisma.aiCall.create({ data: { ...base, ...used, status: 'REFUSED', answer: text, error } });
    await sweepOldCalls(org);
    return { ok: false, status: 'REFUSED', message: error, callId: row.id };
  }

  let value: T | null = null;
  let error = '';
  if (message.stop_reason === 'max_tokens') error = 'The answer was cut off.';
  else {
    try {
      const parsed = req.shape.safeParse(JSON.parse(text));
      if (parsed.success) value = parsed.data;
      else error = 'The answer didn’t have the expected shape.';
    } catch {
      error = 'The answer wasn’t valid JSON.';
    }
  }
  const row = await prisma.aiCall.create({
    data: { ...base, ...used, status: value ? 'OK' : 'INVALID', answer: text, error: value ? null : error },
  });
  await sweepOldCalls(org);
  if (!value) return { ok: false, status: 'INVALID', message: error, callId: row.id };
  return { ok: true, value, callId: row.id, model: used.model };
}
