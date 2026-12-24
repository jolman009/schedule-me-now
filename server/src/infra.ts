import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { ZodError } from 'zod';
import { getAuthAdmin, verifyAccessToken, type AccessClaims } from './supabase';
import { log } from './logging';
import { hit, ruleFor, tooManyMessage } from './rateLimit';

export const config = {
  port: Number(process.env.PORT ?? 4000),
  corsOrigin: (process.env.CORS_ORIGIN ?? 'http://localhost:5173').split(',').map((s) => s.trim()),
  /** Time zone for new businesses until they pick their own. */
  defaultTz: process.env.SITE_TZ ?? 'America/Chicago',
  /** Show "Continue with Google" on both sites. Google must be set up in Supabase first. */
  googleSignIn: process.env.GOOGLE_SIGN_IN?.trim() === 'true',
  notifyQuiet: process.env.NOTIFY_QUIET === 'true' || process.env.NODE_ENV === 'test',
};

export const prisma = new PrismaClient();

// ---------- errors ----------
export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    public body: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

export const ah =
  (fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>): RequestHandler =>
  (req, res, next) =>
    fn(req, res, next).catch(next);

/** A short sentence for the first problem, e.g. "Notes is too long (at most 1000 characters)." */
export function describeZodError(err: ZodError): string {
  const issue = err.issues[0];
  if (!issue) return 'Invalid input';
  const key = [...issue.path].reverse().find((p) => typeof p === 'string') as string | undefined;
  const field = key
    ? key.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/Id$/, '').replace(/^./, (c) => c.toUpperCase()).trim()
    : '';
  if (issue.code === 'too_big' && issue.type === 'string') {
    return `${field || 'A text field'} is too long (at most ${issue.maximum} characters).`;
  }
  if (issue.code === 'too_small' && issue.type === 'string' && issue.minimum === 1) {
    return `${field || 'A required field'} can\u2019t be empty.`;
  }
  return field ? `Invalid input: ${field}. ${issue.message}` : `Invalid input. ${issue.message}`;
}

export function errorHandler(err: unknown, req: Request, res: Response, _next: NextFunction) {
  if (err instanceof HttpError) {
    // Expected (bad input, not allowed, not found): the request log line records the status
    // and code. The message isn't logged: it can name people.
    if (typeof err.body.code === 'string') res.locals.errorCode = err.body.code;
    res.status(err.status).json({ error: err.message, ...err.body });
    return;
  }
  if (err instanceof ZodError) {
    res.locals.errorCode = 'INVALID_INPUT';
    res.status(400).json({ error: describeZodError(err), details: err.flatten() });
    return;
  }
  // express.json() rejects malformed or oversized bodies with a status of its own.
  const status = (err as { status?: unknown })?.status;
  if (typeof status === 'number' && status >= 400 && status < 500) {
    res.locals.errorCode = (err as { type?: string }).type ?? 'BAD_REQUEST';
    res.status(status).json({ error: status === 413 ? 'That request is too large.' : 'That request couldn\u2019t be read.' });
    return;
  }
  // Unexpected: log it once with its stack, and give the person a ref to quote.
  const e = err instanceof Error ? err : new Error(String(err));
  log.error('unhandled error', {
    requestId: req.id,
    method: req.method,
    path: req.originalUrl.split('?')[0],
    error: e.name,
    message: e.message.slice(0, 500),
    stack: e.stack?.split('\n').slice(0, 12).join('\n'),
  });
  res.status(500).json({ error: `Something went wrong (ref ${req.id}). Please try again.`, ref: req.id });
}

// ---------- auth ----------
export type Role = 'SUPERVISOR' | 'WORKER';

/** The signed-in person, always tied to exactly one business. */
export interface AuthUser {
  id: string;
  email: string;
  name: string;
  role: Role;
  workerId: string | null;
  isOwner: boolean;
  organizationId: string;
  organizationName: string;
  /** The business's IANA time zone; all local dates and times use this. */
  tz: string;
  /** ISO weekday the business's week starts on (1 = Monday, 7 = Sunday). */
  weekStartsOn: number;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthUser;
      /** Verified Supabase identity (set even before the person belongs to a business). */
      identity?: AccessClaims;
    }
  }
}

function bearer(req: Request): string | undefined {
  const header = req.headers.authorization ?? '';
  // Only the Authorization header. A token in the URL (?token=) is ignored on purpose:
  // URLs are kept in browser history and server logs, where a token could leak.
  return header.startsWith('Bearer ') ? header.slice(7) : undefined;
}

/** Verify the Supabase access token only. Used by onboarding, before a business exists. */
export const requireIdentity: RequestHandler = (req, res, next) => {
  const token = bearer(req);
  if (!token) return next(new HttpError(401, 'Not signed in'));
  verifyAccessToken(token)
    .then(
      (claims) => {
        if (claims.isAnonymous) return next(new HttpError(401, 'Please sign in with an email account'));
        req.identity = claims;
        // Rate limits count per verified person, so nobody can use up someone else's allowance.
        const rule = ruleFor(req);
        const over = rule ? hit(rule, claims.sub) : null;
        if (over) {
          res.setHeader('Retry-After', String(over.retryAfterSec));
          return next(
            new HttpError(429, tooManyMessage(over.retryAfterSec), { code: 'RATE_LIMITED', retryAfter: over.retryAfterSec }),
          );
        }
        next();
      },
      () => next(new HttpError(401, 'Session expired, please sign in again')),
    );
};

/**
 * Find the app account for a verified Supabase user. An account created before the
 * switch to Supabase (no authUserId yet) is linked the first time its owner signs in
 * with the same email, but only once Supabase confirms they verified that email.
 */
export async function findAppUser(claims: AccessClaims) {
  const include = { organization: { select: { name: true, timezone: true, weekStartsOn: true } } } as const;
  const linked = await prisma.user.findUnique({ where: { authUserId: claims.sub }, include });
  if (linked) return linked;
  if (!claims.email) return null;
  const legacy = await prisma.user.findFirst({ where: { email: claims.email, authUserId: null }, include });
  if (!legacy) return null;
  const info = await getAuthAdmin().getUser(claims.sub).catch(() => null);
  if (!info?.emailConfirmed || info.email !== claims.email) return null;
  return prisma.user.update({ where: { id: legacy.id }, data: { authUserId: claims.sub }, include });
}

/**
 * Every API call: verify the Supabase token, then look the person up in the database
 * on every request, so removing them or changing their role takes effect at once.
 */
export const requireAuth: RequestHandler = (req, res, next) => {
  requireIdentity(req, res, (err?: unknown) => {
    if (err) return next(err);
    findAppUser(req.identity!)
      .then((u) => {
        if (!u) {
          return next(
            new HttpError(403, 'This account isn’t part of a business yet', { code: 'NO_ORGANIZATION' }),
          );
        }
        req.user = {
          id: u.id,
          email: u.email,
          name: u.name,
          role: u.role as Role,
          workerId: u.workerId,
          isOwner: u.isOwner,
          organizationId: u.organizationId,
          organizationName: u.organization.name,
          tz: u.organization.timezone,
          weekStartsOn: u.organization.weekStartsOn,
        };
        next();
      })
      .catch(next);
  });
};

export const requireSupervisor: RequestHandler = (req, _res, next) => {
  if (req.user?.role !== 'SUPERVISOR') return next(new HttpError(403, 'Admin access required'));
  next();
};

/** The signed-in person's business id (every query filters by this). */
export const orgOf = (req: Request) => req.user!.organizationId;

// ---------- audit ----------
export async function audit(
  user: Pick<AuthUser, 'id' | 'email' | 'organizationId'>,
  action: string,
  entityType: string,
  entityId: string,
  summary: string,
  before?: unknown,
  after?: unknown,
) {
  await prisma.auditLog.create({
    data: {
      organizationId: user.organizationId,
      userId: user.id,
      userEmail: user.email,
      action,
      entityType,
      entityId,
      summary,
      before: before === undefined ? null : JSON.stringify(before),
      after: after === undefined ? null : JSON.stringify(after),
    },
  });
}
