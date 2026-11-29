import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import jwt from 'jsonwebtoken';
import { ZodError } from 'zod';

export const config = {
  port: Number(process.env.PORT ?? 4000),
  jwtSecret: process.env.JWT_SECRET ?? 'dev-secret-change-me',
  corsOrigin: (process.env.CORS_ORIGIN ?? 'http://localhost:5173').split(',').map((s) => s.trim()),
  tz: process.env.SITE_TZ ?? 'America/Chicago',
  notifyQuiet: process.env.NOTIFY_QUIET === 'true' || process.env.NODE_ENV === 'test',
};

if (process.env.NODE_ENV === 'production' && config.jwtSecret === 'dev-secret-change-me') {
  throw new Error('JWT_SECRET must be set in production');
}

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
export interface AuthUser {
  id: string;
  email: string;
  name: string;
  role: Role;
  workerId: string | null;
  /** While true, the account can only change its password (first sign-in or after a reset). */
  mustChangePassword: boolean;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

/**
 * Sign-in token. `pwv` records when the password was last changed: changing or
 * resetting a password makes every older token stop working.
 */
export function signToken(user: AuthUser, passwordChangedAt: Date | null): string {
  return jwt.sign({ ...user, pwv: passwordChangedAt ? passwordChangedAt.getTime() : null }, config.jwtSecret, {
    expiresIn: '12h',
  });
}

/**
 * Verify the token, then re-check the account in the database on every request,
 * so removing an account, changing its role, or resetting its password takes
 * effect immediately instead of when the token expires.
 */
export const requireAuth: RequestHandler = (req, _res, next) => {
  const header = req.headers.authorization ?? '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : (req.query.token as string | undefined);
  if (!token) return next(new HttpError(401, 'Not signed in'));
  let payload: AuthUser & { pwv?: number | null };
  try {
    payload = jwt.verify(token, config.jwtSecret) as typeof payload;
  } catch {
    return next(new HttpError(401, 'Session expired, please sign in again'));
  }
  prisma.user
    .findUnique({ where: { id: payload.id } })
    .then((u) => {
      if (!u) return next(new HttpError(401, 'This account no longer exists'));
      const current = u.passwordChangedAt ? u.passwordChangedAt.getTime() : null;
      if (current !== (payload.pwv ?? null)) {
        return next(new HttpError(401, 'Your password was changed. Please sign in again.'));
      }
      req.user = {
        id: u.id,
        email: u.email,
        name: u.name,
        role: u.role as Role,
        workerId: u.workerId,
        mustChangePassword: u.mustChangePassword,
      };
      // Until the password is changed, only /api/auth/* (me, change-password) works.
      if (u.mustChangePassword && !req.originalUrl.startsWith('/api/auth/')) {
        return next(new HttpError(403, 'Please choose a new password first', { code: 'PASSWORD_CHANGE_REQUIRED' }));
      }
      next();
    })
    .catch(next);
};

export const requireSupervisor: RequestHandler = (req, _res, next) => {
  if (req.user?.role !== 'SUPERVISOR') return next(new HttpError(403, 'Supervisor access required'));
  next();
};

// ---------- audit ----------
export async function audit(
  user: AuthUser | undefined,
  action: string,
  entityType: string,
  entityId: string,
  summary: string,
  before?: unknown,
  after?: unknown,
) {
  await prisma.auditLog.create({
    data: {
      userId: user?.id ?? null,
      userEmail: user?.email ?? 'system',
      action,
      entityType,
      entityId,
      summary,
      before: before === undefined ? null : JSON.stringify(before),
      after: after === undefined ? null : JSON.stringify(after),
    },
  });
}
