/**
 * Structured logs: one JSON object per line, which Vercel's Runtime Logs can search and filter.
 *
 * Rules for anything logged here:
 * - ids only (request, business, user). Never emails, names, phone numbers, notes or tokens.
 * - paths without the query string (searches and filters can hold names).
 *
 * LOG_LEVEL picks how much is written: debug, info (default), warn, error or silent.
 * Tests default to silent.
 */
import { randomBytes } from 'node:crypto';
import type { RequestHandler } from 'express';

export const LOG_LEVELS = ['debug', 'info', 'warn', 'error', 'silent'] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];
const rank: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40, silent: 100 };

function currentLevel(): LogLevel {
  const fromEnv = process.env.LOG_LEVEL as LogLevel | undefined;
  if (fromEnv && fromEnv in rank) return fromEnv;
  return process.env.NODE_ENV === 'test' ? 'silent' : 'info';
}

let level: LogLevel = currentLevel();
/** Tests can switch logging on to check what is written. */
export function setLogLevel(next: LogLevel) {
  level = next;
}

type Fields = Record<string, unknown>;

function write(at: Exclude<LogLevel, 'silent'>, msg: string, fields: Fields = {}) {
  if (rank[at] < rank[level]) return;
  const line = JSON.stringify({ time: new Date().toISOString(), level: at, msg, ...fields });
  if (at === 'error') console.error(line);
  else if (at === 'warn') console.warn(line);
  else console.log(line);
}

export const log = {
  debug: (msg: string, fields?: Fields) => write('debug', msg, fields),
  info: (msg: string, fields?: Fields) => write('info', msg, fields),
  warn: (msg: string, fields?: Fields) => write('warn', msg, fields),
  error: (msg: string, fields?: Fields) => write('error', msg, fields),
};

/** Short, readable request id, e.g. "3f9a2c7e81b0". Enough to find one request in the logs. */
export function newRequestId(): string {
  return randomBytes(6).toString('hex');
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      /** Id of this request, also sent back in the X-Request-Id header and in error refs. */
      id: string;
    }
  }
}

/**
 * Give every request an id, send it back in X-Request-Id, and write one log line when the
 * response finishes. Only API calls are logged (not the web app's files).
 */
export const requestLogger: RequestHandler = (req, res, next) => {
  req.id = newRequestId();
  res.setHeader('X-Request-Id', req.id);
  const started = process.hrtime.bigint();

  res.on('finish', () => {
    const path = req.originalUrl.split('?')[0];
    if (!path.startsWith('/api/')) return;
    const ms = Number((process.hrtime.bigint() - started) / 1000n) / 1000;
    const fields: Fields = {
      requestId: req.id,
      method: req.method,
      path,
      status: res.statusCode,
      ms: Math.round(ms * 10) / 10,
    };
    if (req.user) {
      fields.orgId = req.user.organizationId;
      fields.userId = req.user.id;
    }
    // Vercel's own id for the request, to jump from a log line to Vercel's request view.
    const vercelId = req.headers['x-vercel-id'];
    if (typeof vercelId === 'string') fields.vercelId = vercelId.slice(0, 100);
    if (res.locals.errorCode) fields.code = res.locals.errorCode;
    const at = res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info';
    // Health checks from uptime monitors would drown everything else out.
    if (path === '/api/health' && at === 'info') return log.debug('request', fields);
    log[at]('request', fields);
  });
  next();
};
