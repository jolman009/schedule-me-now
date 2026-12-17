/**
 * Rate limits: slow down repeated calls that send emails, change records or build files.
 *
 * Counts live in this server copy's memory. Vercel can run several copies at once, so the
 * limits stop bursts and runaway scripts; they are not exact. Each rule counts per signed-in
 * person, checked right after their sign-in is verified, so nobody can use up someone
 * else's allowance. Calls that work without signing in (health, public config) are cheap
 * and not limited.
 *
 * Tests switch the limits off unless a test turns them on (setRateLimitsEnabled).
 */
import type { Request } from 'express';

export interface Rule {
  name: string;
  method: string;
  /** Matched against the path without the query string. */
  path: RegExp;
  limit: number;
  windowMs: number;
}

const MIN = 60_000;
const HOUR = 60 * MIN;

/** Per-person rules, checked after sign-in. */
export const RULES: Rule[] = [
  { name: 'business-signup', method: 'POST', path: /^\/api\/auth\/onboarding\/?$/, limit: 5, windowMs: HOUR },
  {
    name: 'emails',
    method: 'POST',
    path: /^\/api\/(workers\/[^/]+\/(invite|send-password-reset)|admin\/users(\/[^/]+\/send-password-reset)?)\/?$/,
    limit: 30,
    windowMs: HOUR,
  },
  { name: 'clock', method: 'POST', path: /^\/api\/me\/clock\/?$/, limit: 12, windowMs: MIN },
  {
    name: 'requests',
    method: 'POST',
    path: /^\/api\/me\/(time-off|shift-requests|assignments\/[^/]+\/callout)\/?$/,
    limit: 20,
    windowMs: 10 * MIN,
  },
  { name: 'exports', method: 'GET', path: /^\/api\/(reports\/(.+\/)?export\/|admin\/export\/?$)/, limit: 30, windowMs: 10 * MIN },
  { name: 'autofill', method: 'POST', path: /^\/api\/autofill\/?$/, limit: 20, windowMs: 10 * MIN },
  // Each summary may cost money; the per-business hourly and monthly caps in ai.ts apply too.
  { name: 'ai', method: 'POST', path: /^\/api\/ai\/summary\/?$/, limit: 60, windowMs: 10 * MIN },
  { name: 'ai-ask', method: 'POST', path: /^\/api\/ai\/ask\/?$/, limit: 20, windowMs: 10 * MIN },
  { name: 'clear-data', method: 'POST', path: /^\/api\/admin\/reset-data\/?$/, limit: 5, windowMs: HOUR },
  // Turning alerts on is repeated on each visit (harmless); test alerts go to the person's own devices.
  { name: 'push', method: 'POST', path: /^\/api\/push\/(subscriptions|test)\/?$/, limit: 30, windowMs: 10 * MIN },
  { name: 'delete-business', method: 'POST', path: /^\/api\/admin\/delete-business\/?$/, limit: 5, windowMs: HOUR },
];

let enabled = process.env.NODE_ENV !== 'test';
export function setRateLimitsEnabled(on: boolean) {
  enabled = on;
  counts.clear();
}

/** key -> calls in the current window. Fixed windows: simple and cheap. */
const counts = new Map<string, { count: number; resetAt: number }>();
let lastSweep = 0;

function sweep(now: number) {
  if (now - lastSweep < MIN) return;
  lastSweep = now;
  for (const [key, entry] of counts) if (entry.resetAt <= now) counts.delete(key);
}

export interface Limited {
  rule: Rule;
  retryAfterSec: number;
}

/** Count one call against `rule` for `who`; returns how long to wait if over the limit. */
export function hit(rule: Rule, who: string, now = Date.now()): Limited | null {
  if (!enabled) return null;
  sweep(now);
  const key = `${rule.name}:${who}`;
  let entry = counts.get(key);
  if (!entry || entry.resetAt <= now) {
    entry = { count: 0, resetAt: now + rule.windowMs };
    counts.set(key, entry);
  }
  entry.count += 1;
  if (entry.count <= rule.limit) return null;
  return { rule, retryAfterSec: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)) };
}

const pathOf = (req: Request) => req.originalUrl.split('?')[0];

/** The per-person rule this call falls under, if any. */
export function ruleFor(req: Request): Rule | undefined {
  const path = pathOf(req);
  return RULES.find((r) => r.method === req.method && r.path.test(path));
}

export function tooManyMessage(retryAfterSec: number): string {
  const minutes = Math.ceil(retryAfterSec / 60);
  const wait = retryAfterSec < 60 ? 'a minute' : minutes === 1 ? '1 minute' : `${minutes} minutes`;
  return `Too many tries. Please wait ${wait} and try again.`;
}
