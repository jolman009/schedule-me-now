import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { ZodError } from 'zod';
import { getAuthAdmin, verifyAccessToken, type AccessClaims } from './supabase';

export const config = {
  port: Number(process.env.PORT ?? 4000),
  corsOrigin: (process.env.CORS_ORIGIN ?? 'http://localhost:5173').split(',').map((s) => s.trim()),
  /** Time zone for new businesses until they pick their own. */
  defaultTz: process.env.SITE_TZ ?? 'America/Chicago',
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

export function errorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction) {
  if (err instanceof HttpError) {
    res.status(err.status).json({ error: err.message, ...err.body });
    return;
  }
  if (err instanceof ZodError) {
    res.status(400).json({ error: 'Invalid input', details: err.flatten() });
    return;
  }
  console.error(err);
  res.status(500).json({ error: 'Internal server error' });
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
export const requireIdentity: RequestHandler = (req, _res, next) => {
  const token = bearer(req);
  if (!token) return next(new HttpError(401, 'Not signed in'));
  verifyAccessToken(token)
    .then((claims) => {
      if (claims.isAnonymous) return next(new HttpError(401, 'Please sign in with an email account'));
      req.identity = claims;
      next();
    })
    .catch(() => next(new HttpError(401, 'Session expired, please sign in again')));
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
